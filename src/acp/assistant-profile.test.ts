// Flow 541 T6: `keryx acp --profile assistant` behaves as the shell profile, but every session is
// bound to the assistant workspace (`~/.keryx/assistant`): created on demand, owner-only, and never
// captured by a git repository above it.

import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { resolveAcpProfile } from "../commands/acp";
import type { NormalizedEvent, ProviderPort, StreamOptions } from "../harness/provider/types";
import { keryxConfigDir } from "../lib/config-dir";
import { assistantWorkspaceDir } from "../lib/keryx-home";
import { projectRoutingFile } from "../harness/routing/config-file";
import { PROJECT_ROOT_PIN_FILE, resolveProjectRoot } from "../session/paths";
import { ensureAssistantWorkspace } from "./assistant-workspace";
import { acpProfileExtensions, isShellBehaviourProfile, keryxAcpProfileMeta } from "./profile";
import { ACP_PROTOCOL_VERSION } from "./protocol";
import { harness } from "./server-harness.test-helpers";
import type { AcpShellRosterInput } from "./shell-roster";

type Harness = ReturnType<typeof harness>;

const CAPABILITIES = {
  streaming: true, toolCalls: false, parallelToolCalls: false, structuredOutput: false, reasoningMetadata: false,
  promptCaching: false, vision: false, tokenCounting: false, modelListing: false,
};

/** A provider that answers every call with one text reply. */
const provider: ProviderPort = {
  describe: () => ({ capabilities: CAPABILITIES, descriptor: { providerId: "test" } }),
  stream: (_request, opts: StreamOptions): AsyncIterable<NormalizedEvent> =>
    (async function* (): AsyncGenerator<NormalizedEvent> {
      yield { sequence: 0, attemptId: opts.attemptId, kind: "text_delta", text: "answer" } as NormalizedEvent;
      yield { sequence: 1, attemptId: opts.attemptId, kind: "model_end" } as NormalizedEvent;
    })(),
};

const cleanup: string[] = [];
afterEach(() => {
  for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A home directory that is itself a git work tree, the case that must not capture the workspace. */
function gitHome(): string {
  const home = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-assistant-home-")));
  cleanup.push(home);
  mkdirSync(path.join(home, ".git"));
  return home;
}

async function initialize(h: Harness): Promise<Record<string, unknown> | undefined> {
  const init = h.request("initialize", { protocolVersion: ACP_PROTOCOL_VERSION, clientCapabilities: {} });
  const reply = await h.waitFor((frame) => frame.id === init);
  const meta = reply.result?.["_meta"] as { keryx?: Record<string, unknown> } | undefined;
  return meta?.keryx;
}

async function newSession(h: Harness, cwd: string): Promise<string> {
  const request = h.request("session/new", { cwd, mcpServers: [] });
  const reply = await h.waitFor((frame) => frame.id === request);
  expect(reply.error).toBeUndefined();
  return String(reply.result?.["sessionId"]);
}

/** Runs one turn so the session's roster is built, and returns what the roster builder was given. */
async function rosterInputOf(h: Harness, sessionId: string, captured: AcpShellRosterInput[]): Promise<AcpShellRosterInput> {
  const prompt = h.request("session/prompt", { sessionId, prompt: [{ type: "text", text: "hello" }] });
  const reply = await h.waitFor((frame) => frame.id === prompt);
  expect(reply.result?.["stopReason"]).toBe("end_turn");
  const input = captured.at(-1);
  if (input === undefined) throw new Error("the roster was never built");
  return input;
}

async function listedCwds(h: Harness, cwd?: string): Promise<string[]> {
  const request = h.request("session/list", cwd === undefined ? {} : { cwd });
  const reply = await h.waitFor((frame) => frame.id === request);
  const sessions = (reply.result?.["sessions"] ?? []) as { cwd: string }[];
  return sessions.map((session) => session.cwd);
}

test("the CLI accepts --profile assistant and it reports shell behaviour under its own name", () => {
  expect(resolveAcpProfile({ profile: "assistant" })).toEqual({ ok: true, profile: "assistant" });
  const refused = resolveAcpProfile({ profile: "nope" });
  expect(refused.ok).toBe(false);
  if (!refused.ok) expect(refused.message).toContain("editor, shell, assistant");
  expect(isShellBehaviourProfile("assistant")).toBe(true);
  expect(isShellBehaviourProfile("shell")).toBe(true);
  expect(isShellBehaviourProfile("editor")).toBe(false);
  // The shell profile's extensions, plus the assistant's send to a project's session (flow 541 T7) and the
  // message from its Telegram topic (and the word that one could not be delivered), the project session's reply and
  // Keryx Desktop's project list.
  expect(acpProfileExtensions("assistant")).toEqual([
    ...acpProfileExtensions("shell"),
    "_keryx/assistant/send_to_project",
    "_keryx/assistant/incoming",
    "_keryx/assistant/incoming_undelivered",
    "_keryx/assistant/project_reply",
    "_keryx/assistant/desktop_projects",
    "_keryx/assistant/address_book",
  ]);
  const meta = keryxAcpProfileMeta("assistant");
  expect(meta.profile).toBe("assistant");
  expect(meta.liveSessions).toBe(true);
  expect(meta.profiles).toContain("assistant");
});

test("the workspace is the user store's assistant directory, apart from the decider's data directory", () => {
  const home = gitHome();
  const env = { KERYX_HOME: home };
  expect(assistantWorkspaceDir(env)).toBe(path.join(home, ".keryx", "assistant"));
  expect(assistantWorkspaceDir(env)).not.toBe(path.join(keryxConfigDir(), "assistant"));
});

test("the workspace is created owner-only when missing, and a git parent does not capture its root", () => {
  const home = gitHome();
  const workspace = assistantWorkspaceDir({}, home);
  // The parent is a git work tree: without the pin the root would walk up to it.
  expect(resolveProjectRoot(path.join(home, "anything"))).toBe(home);
  expect(ensureAssistantWorkspace(workspace)).toBe(workspace);
  const stat = statSync(workspace);
  expect(stat.isDirectory()).toBe(true);
  expect(stat.mode & 0o777).toBe(0o700);
  expect(resolveProjectRoot(workspace)).toBe(workspace);
  expect(resolveProjectRoot(path.join(workspace, "notes"))).toBe(workspace);
  // Idempotent: a second call leaves the directory as it is.
  expect(ensureAssistantWorkspace(workspace)).toBe(workspace);
});

test("a file where the workspace should be is refused, not reused", () => {
  const home = gitHome();
  const workspace = assistantWorkspaceDir({}, home);
  mkdirSync(path.dirname(workspace), { recursive: true });
  writeFileSync(workspace, "not a directory");
  expect(() => ensureAssistantWorkspace(workspace)).toThrow(/not a directory/);
});

test("--profile assistant binds every session to the workspace, also below a git repository", async () => {
  const home = gitHome();
  const workspace = assistantWorkspaceDir({}, home);
  const captured: AcpShellRosterInput[] = [];
  const h = harness({
    profile: "assistant",
    provider,
    assistantWorkspace: workspace,
    buildShellRoster: (input) => {
      captured.push(input);
      return [];
    },
  });
  try {
    const meta = await initialize(h);
    expect(meta?.["profile"]).toBe("assistant");
    expect(meta?.["liveSessions"]).toBe(true);
    // The client's cwd is a directory of the git repository; the session ignores it.
    const sessionId = await newSession(h, home);
    expect(statSync(workspace).isDirectory()).toBe(true);
    const input = await rosterInputOf(h, sessionId, captured);
    expect(input.root).toBe(workspace);
    expect(input.assistant).toBeDefined();
    // The store keyed the session at the workspace too, and listing ignores the cwd asked for.
    expect(await listedCwds(h)).toEqual([workspace]);
    expect(await listedCwds(h, home)).toEqual([workspace]);
    // A held session reloads under any cwd the client sends.
    const load = h.request("session/load", { sessionId, cwd: home, mcpServers: [] });
    const loaded = await h.waitFor((frame) => frame.id === load);
    expect(loaded.error).toBeUndefined();
  } finally {
    await h.end();
  }
});

// Flow 542 (flow 541 review r1 deferred minors).

test("r1 F-041: session/list before any session/new creates the workspace and lists nothing from the git home", async () => {
  const home = gitHome();
  const workspace = assistantWorkspaceDir({}, home);
  const h = harness({ profile: "assistant", provider, assistantWorkspace: workspace, dataDir: path.join(home, "data") });
  try {
    await initialize(h);
    expect(existsSync(workspace)).toBe(false);
    expect(await listedCwds(h)).toEqual([]);
    // The pin exists now, so the store key is the workspace and no later walk reaches the git home.
    expect(existsSync(path.join(workspace, PROJECT_ROOT_PIN_FILE))).toBe(true);
    expect(resolveProjectRoot(workspace)).toBe(workspace);
  } finally {
    await h.end();
  }
});

test("r1 F-043: the workspace's parent is created and kept owner-only whatever the umask", () => {
  const home = gitHome();
  const workspace = assistantWorkspaceDir({}, home);
  const previous = process.umask(0o002);
  try {
    ensureAssistantWorkspace(workspace);
    expect(statSync(path.dirname(workspace)).mode & 0o777).toBe(0o700);
    expect(statSync(workspace).mode & 0o777).toBe(0o700);
    // A parent made group-readable by an older release is tightened too.
    chmodSync(path.dirname(workspace), 0o775);
    ensureAssistantWorkspace(workspace);
    expect(statSync(path.dirname(workspace)).mode & 0o777).toBe(0o700);
  } finally {
    process.umask(previous);
  }
});

test("r1 F-044: a relative KERYX_HOME gives one absolute workspace path", () => {
  const workspace = assistantWorkspaceDir({ KERYX_HOME: "relative-home" });
  expect(path.isAbsolute(workspace)).toBe(true);
  expect(workspace).toBe(path.resolve("relative-home", ".keryx", "assistant"));
});

test("r1 F-044: a relative workspace option is resolved once, so the held-session check agrees with the registry", async () => {
  const home = gitHome();
  const relative = path.relative(process.cwd(), assistantWorkspaceDir({}, home));
  const h = harness({ profile: "assistant", provider, assistantWorkspace: relative });
  try {
    await initialize(h);
    const sessionId = await newSession(h, home);
    const load = h.request("session/load", { sessionId, cwd: home, mcpServers: [] });
    expect((await h.waitFor((frame) => frame.id === load)).error).toBeUndefined();
    expect(await listedCwds(h)).toEqual([path.resolve(relative)]);
  } finally {
    await h.end();
  }
});

test("r1 F-090: a stored assistant session loads in a fresh connection under a different cwd", async () => {
  const home = gitHome();
  const workspace = assistantWorkspaceDir({}, home);
  const dataDir = path.join(home, "data");
  const first = harness({ profile: "assistant", provider, assistantWorkspace: workspace, dataDir });
  let sessionId: string;
  try {
    await initialize(first);
    sessionId = await newSession(first, home);
  } finally {
    await first.end();
  }
  const second = harness({ profile: "assistant", provider, assistantWorkspace: workspace, dataDir });
  try {
    await initialize(second);
    // Not held by this connection: the load goes through the store, keyed at the workspace.
    const elsewhere = path.join(home, "elsewhere");
    mkdirSync(elsewhere);
    const load = second.request("session/load", { sessionId, cwd: elsewhere, mcpServers: [] });
    const loaded = await second.waitFor((frame) => frame.id === load);
    expect(loaded.error).toBeUndefined();
    expect(await listedCwds(second, elsewhere)).toEqual([workspace]);
    // Control: a session id the store never saw is refused.
    const missing = second.request("session/load", { sessionId: "00000000-0000-4000-8000-000000000000", cwd: elsewhere, mcpServers: [] });
    expect((await second.waitFor((frame) => frame.id === missing)).error).toBeDefined();
  } finally {
    await second.end();
  }
});

describe("r1 F-052: the Hub sessions and routing requests are pinned to the assistant workspace", () => {
  const hubSessionId = "00000000-0000-4000-8000-000000000000";

  function probe(profile: "assistant" | "shell", workspace: string) {
    const seen: string[] = [];
    const h = harness({
      profile,
      provider,
      assistantWorkspace: workspace,
      shellConfigDir: path.join(workspace, "..", "config"),
      hubSessions: {
        resolveBinding: async (project: string) => {
          seen.push(project);
          return undefined;
        },
      },
    });
    return { h, seen };
  }

  for (const [method, extra] of [["_keryx/hub_sessions", {}], ["_keryx/hub_session_pull", { hubSessionId }]] as const) {
    test(`${method} reads the workspace, not the client's cwd`, async () => {
      const home = gitHome();
      const workspace = assistantWorkspaceDir({}, home);
      const project = path.join(home, "project");
      mkdirSync(path.join(project, ".git"), { recursive: true });
      const { h, seen } = probe("assistant", workspace);
      try {
        await initialize(h);
        const id = h.request(method, { cwd: project, ...extra });
        const reply = await h.waitFor((frame) => frame.id === id);
        expect(reply.error).toBeUndefined();
        expect(seen.length).toBeGreaterThan(0);
        expect(seen.every((root) => root === workspace)).toBe(true);
        expect(existsSync(path.join(workspace, PROJECT_ROOT_PIN_FILE))).toBe(true);
      } finally {
        await h.end();
      }
    });

    test(`${method}: the shell profile still reads the client's project (control)`, async () => {
      const home = gitHome();
      const project = path.join(home, "project");
      mkdirSync(path.join(project, ".git"), { recursive: true });
      const { h, seen } = probe("shell", assistantWorkspaceDir({}, home));
      try {
        await initialize(h);
        const id = h.request(method, { cwd: project, ...extra });
        await h.waitFor((frame) => frame.id === id);
        expect(seen).toContain(project);
      } finally {
        await h.end();
      }
    });
  }

  for (const method of ["_keryx/routing/get", "_keryx/routing/set"] as const) {
    // The client's project holds a routing layer that does not parse: reading it is the observable use of the cwd.
    const brokenProject = (home: string): string => {
      const project = path.join(home, "project");
      mkdirSync(project, { recursive: true });
      writeFileSync(projectRoutingFile(project), JSON.stringify({ modelRouting: { enabled: true } }));
      return project;
    };

    test(`${method} ignores the client's cwd and reads the workspace's routing layer`, async () => {
      const home = gitHome();
      const workspace = assistantWorkspaceDir({}, home);
      const project = brokenProject(home);
      const { h } = probe("assistant", workspace);
      try {
        await initialize(h);
        const id = h.request(method, { cwd: project, route: false });
        const reply = await h.waitFor((frame) => frame.id === id);
        expect(reply.error).toBeUndefined();
        expect(existsSync(path.join(workspace, PROJECT_ROOT_PIN_FILE))).toBe(true);
      } finally {
        await h.end();
      }
    });

    test(`${method}: the shell profile still reads the client's project (control)`, async () => {
      const home = gitHome();
      const project = brokenProject(home);
      const { h } = probe("shell", assistantWorkspaceDir({}, home));
      try {
        await initialize(h);
        const id = h.request(method, { cwd: project, route: false });
        const reply = await h.waitFor((frame) => frame.id === id);
        expect(reply.error?.message).toContain("modelRouting");
      } finally {
        await h.end();
      }
    });
  }
});

test("the shell profile is unchanged: its root still walks up to the git repository", async () => {
  const home = gitHome();
  const project = path.join(home, "project", "sub");
  mkdirSync(project, { recursive: true });
  const captured: AcpShellRosterInput[] = [];
  const h = harness({
    profile: "shell",
    provider,
    assistantWorkspace: assistantWorkspaceDir({}, home),
    buildShellRoster: (input) => {
      captured.push(input);
      return [];
    },
  });
  try {
    const meta = await initialize(h);
    expect(meta?.["profile"]).toBe("shell");
    const sessionId = await newSession(h, project);
    const input = await rosterInputOf(h, sessionId, captured);
    expect(input.root).toBe(home);
    expect(input.assistant).toBeUndefined();
    expect(await listedCwds(h, project)).toEqual([home]);
  } finally {
    await h.end();
  }
});
