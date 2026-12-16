// Flow 541 T6: `keryx acp --profile assistant` behaves as the shell profile, but every session is
// bound to the assistant workspace (`~/.keryx/assistant`): created on demand, owner-only, and never
// captured by a git repository above it.

import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { resolveAcpProfile } from "../commands/acp";
import type { NormalizedEvent, ProviderPort, StreamOptions } from "../harness/provider/types";
import { keryxConfigDir } from "../lib/config-dir";
import { assistantWorkspaceDir } from "../lib/keryx-home";
import { resolveProjectRoot } from "../session/paths";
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
  // The shell profile's extensions, plus the assistant's send to a project's session (flow 541 T7).
  expect(acpProfileExtensions("assistant")).toEqual([...acpProfileExtensions("shell"), "_keryx/assistant/send_to_project"]);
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
