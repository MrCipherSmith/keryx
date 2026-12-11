// `/sessions` in the readline shell (hub-session-sync specification 5.4.2; flow 534 AC9).
//
// The first part drives the handler with a scripted prompt and a captured output against the real Hub
// application in this process: sessions reach the Hub through the real uploader, and a restore goes
// through the real session store.
//
// The second part drives the real readline loops (`runAgentRepl`, `runShell`) over typed lines, with the
// session store in a directory of the test. The checkout of those tests is not connected to a Hub.

import type { SessionRecordedModel } from "../session/store";
import { modelUnavailableLine } from "../session/sync/restore";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { CI_ENV_VARS } from "../capability/external-agents";
import type { NormalizedEvent, NormalizedRequest, ProviderDescription, ProviderPort } from "../harness/provider/types";
import type { MetaprojectPort } from "../harness/tool/metaproject-port";
import { origin } from "../hub/session-sync/hub-harness.test-support";
import type { SessionLeaseHandle } from "../session/lease";
import { sessionDir } from "../session/paths";
import { createSession, listSessions, loadContext, persistHistory, readSessionRestoredFrom, shortSessionId, type SessionRestoredFrom } from "../session/store";
import type { CheckoutGitState } from "../session/sync/git-state";
import type { HubSyncFetch } from "../session/sync/hub-client";
import { forgetHubSession } from "../session/sync/hub-library";
import { syncWire, syncWorld, turns, workspace, type LocalSession, type SyncWorld, type Workspace } from "../session/sync/sender.test-support";
import { ensureInstallationId } from "../session/sync/state";
import { uploadSession } from "../session/sync/uploader";
import type { AgentDeps } from "./agent";
import { readlineAgentHelpText, runAgentRepl, runShell } from "./shell";
import { HUB_PICKER_PAGE_ROWS } from "../session/sync/hub-picker";
import { READLINE_SESSIONS_HUB_LIMIT, runReadlineSessions, type ReadlineSessionsChoice, type ReadlineSessionsInput } from "./shell-hub-sessions";
import type { ShellDeps } from "./shell-types";

const NOW = "2026-12-08T12:00:00.000Z";
const RECORDED_REPOSITORY = "git.example.test/team/recorded-repo";
const OTHER_REPOSITORY = "git.example.test/team/other-repo";

// ── The handler against the real Hub ────────────────────────────────────────

let w: SyncWorld;
const workspaces: Workspace[] = [];

beforeAll(async () => {
  w = await syncWorld("hub-readline-sessions-");
});
afterAll(() => w?.h.close());
afterEach(() => {
  for (const ws of workspaces.splice(0)) ws.cleanup();
});

function installation(): Workspace {
  const ws = workspace("keryx-readline-sessions-");
  workspaces.push(ws);
  return ws;
}

const direct: HubSyncFetch = (input, init) => w.h.app.fetch(new Request(input, init));

/** A session written by `ws` and sent to the Hub by the real uploader. */
async function uploaded(ws: Workspace, title: string, git?: CheckoutGitState): Promise<{ local: LocalSession; hubSessionId: string }> {
  const local = ws.session({ title });
  local.write(turns(4, title));
  const outcome = await uploadSession({
    sessionDir: local.dir, dataDir: ws.dataDir, binding: { url: origin, projectId: w.projectId }, token: () => w.token.value,
    installationId: ensureInstallationId(ws.dataDir), machineLabel: "origin-machine", ...(git !== undefined ? { git } : {}), fetch: direct, now: () => new Date(w.h.now()),
  });
  if (outcome.kind !== "synced") throw new Error(`the upload did not complete: ${JSON.stringify(outcome)}`);
  return { local, hubSessionId: outcome.hubSessionId };
}

/** What the person types at a prompt: a fixed line, the end of input, or a line worked out from what was printed so far. */
type Typed = string | undefined | ((printed: string) => string | Promise<string>);

interface Run {
  choice: ReadlineSessionsChoice;
  printed: string;
  questions: string[];
}

async function drive(ws: Workspace, typed: Typed[], overrides: Partial<ReadlineSessionsInput> = {}): Promise<Run> {
  const printed: string[] = [];
  const questions: string[] = [];
  const script = [...typed];
  const choice = await runReadlineSessions({
    cwd: ws.cwd,
    dataDir: ws.dataDir,
    resolveBinding: async (projectPath) => (projectPath === ws.cwd ? w.binding("manual") : undefined),
    env: w.env(),
    fetch: direct,
    now: () => new Date(NOW),
    collectGitState: async () => undefined,
    print: (text) => { printed.push(text); },
    prompt: async (question) => {
      questions.push(question);
      if (script.length === 0) throw new Error(`the handler asked more than the test answers: ${question}`);
      const next = script.shift();
      return typeof next === "function" ? next(printed.join("")) : next;
    },
    ...overrides,
  });
  expect(script).toEqual([]);
  return { choice, printed: printed.join(""), questions };
}

/** The number the printed list gives the row that holds `text`. */
function numberOf(printed: string, text: string): string {
  const line = printed.split("\n").find((candidate) => candidate.includes(text));
  const number = line === undefined ? undefined : /^\s*(\d+)\.\s/.exec(line)?.[1];
  if (number === undefined) throw new Error(`no numbered row holds "${text}" in:\n${printed}`);
  return number;
}

const sessionsOf = (ws: Workspace): string[] => listSessions(ws.cwd, ws.dataDir).map((summary) => summary.id);
const NONE: ReadlineSessionsChoice = { kind: "none" };

describe("runReadlineSessions against the Hub", () => {
  test("a Hub row recorded with a model this machine cannot run: the check is asked, and one line names the recorded pair", async () => {
    await uploaded(installation(), "readline stored with another model");
    const here = installation();
    const asked: SessionRecordedModel[] = [];

    const run = await drive(here, [(printed) => numberOf(printed, "readline stored with another model")], {
      isModelConfigured: (recorded) => { asked.push(recorded); return false; },
    });

    expect(run.choice.kind).toBe("switch");
    expect(asked).toHaveLength(1);
    expect(run.printed).toContain(`${modelUnavailableLine(asked[0]!)}\n`);
    const configured = await drive(installation(), [(printed) => numberOf(printed, "readline stored with another model")], { isModelConfigured: () => true });
    expect(configured.printed).not.toContain("is not configured on this machine");
  });

  test("the list is the local sessions and then the From Hub group, numbered as one list; the number of a Hub row restores it and returns that session", async () => {
    const source = await uploaded(installation(), "readline stored on the Hub");
    const here = installation();
    const mine = here.session({ title: "readline local work" });
    mine.write(turns(2));

    const run = await drive(here, [(printed) => numberOf(printed, "readline stored on the Hub")]);

    const lines = run.printed.split("\n");
    const localAt = lines.findIndex((line) => line.includes("readline local work"));
    const headingAt = lines.findIndex((line) => line.includes("From Hub"));
    const hubAt = lines.findIndex((line) => line.includes("readline stored on the Hub"));
    expect(localAt).toBeGreaterThan(-1);
    expect(headingAt).toBeGreaterThan(localAt);
    expect(hubAt).toBeGreaterThan(headingAt);
    expect(numberOf(run.printed, "readline local work")).toBe("1");
    expect(Number(numberOf(run.printed, "readline stored on the Hub"))).toBeGreaterThan(1);
    expect(lines[hubAt]).toContain("origin-machine");
    expect(run.questions).toHaveLength(1);

    if (run.choice.kind !== "switch") throw new Error(`expected a session to switch to, got ${JSON.stringify(run.choice)}`);
    expect(run.choice.sessionId).not.toBe(source.local.id);
    expect(sessionsOf(here).sort()).toEqual([mine.id, run.choice.sessionId].sort());
    expect(loadContext(here.cwd, run.choice.sessionId, here.dataDir).map((line) => line.content)).toEqual(turns(4, "readline stored on the Hub").map((line) => line.content));
    expect(readSessionRestoredFrom(sessionDir(here.cwd, run.choice.sessionId, here.dataDir))?.hubSessionId).toBe(source.hubSessionId);
    expect(run.printed).toContain(shortSessionId(run.choice.sessionId));
  });

  test("the number of a local row returns that local session and asks nothing more of the Hub", async () => {
    await uploaded(installation(), "readline another stored session");
    const here = installation();
    const older = here.session({ title: "readline older local" });
    older.write(turns(2));
    const wire = syncWire(w.h);

    const run = await drive(here, [(printed) => numberOf(printed, "readline older local")], { fetch: wire.fetch });

    expect(run.choice).toEqual({ kind: "switch", sessionId: older.id });
    expect(sessionsOf(here)).toEqual([older.id]);
    // Only the listing was read: no session record, no archive.
    expect(wire.log.map((exchange) => exchange.route)).toEqual(["synced-sessions"]);
    expect(wire.mutations()).toEqual([]);
  });

  test("a session of this installation that is still local is one local row, not a second row under From Hub", async () => {
    const here = installation();
    const mine = await uploaded(here, "readline uploaded from here");

    const run = await drive(here, [""]);

    expect(run.printed.split("\n").filter((line) => line.includes("readline uploaded from here"))).toHaveLength(1);
    expect(numberOf(run.printed, "readline uploaded from here")).toBe("1");
    expect(sessionsOf(here)).toEqual([mine.local.id]);
  });

  // SEC-W17-001: both Hub lines of the list are escaped for the terminal. The character below is one the picker's own
  // cleaner leaves in and the terminal escape rewrites, so only the escape at the print site keeps it out.
  const INVISIBLE = "\u3164";

  test("a Hub row whose title carries an invisible character is printed without it", async () => {
    await uploaded(installation(), "readline escape row title");
    const here = installation();
    const tampered: HubSyncFetch = async (input, init) => {
      const answer = await direct(input, init);
      const text = (await answer.text()).replaceAll("readline escape row title", `readline escape${INVISIBLE} row title`);
      return new Response(text, { status: answer.status, headers: answer.headers });
    };

    const run = await drive(here, [""], { fetch: tampered });

    const row = run.printed.split("\n").find((line) => line.includes("readline escape") && line.includes("row title"));
    expect(row).toBeDefined();
    expect(row).toMatch(/^\s*\d+\.\s/);
    expect(run.printed).not.toContain(INVISIBLE);
  });

  test("the line shown in place of the Hub rows is printed without an invisible character the Hub put into its refusal", async () => {
    const here = installation();
    const refusing: HubSyncFetch = async () =>
      new Response(JSON.stringify({ error: { code: "not-a-known-code", message: `refused${INVISIBLE} for a reason` } }), {
        status: 418, headers: { "content-type": "application/json" },
      });

    const run = await drive(here, [], { fetch: refusing });

    const line = run.printed.split("\n").find((candidate) => candidate.includes("not available:"));
    expect(line).toBeDefined();
    // The Hub's own words reached the line, without the character.
    expect(line).toContain("refused");
    expect(line).toContain("for a reason");
    expect(run.printed).not.toContain(INVISIBLE);
  });

  test("a checkout that is not connected: the group is one line with the reason, and a local row can still be chosen", async () => {
    const here = installation();
    const mine = here.session({ title: "readline local while offline" });
    mine.write(turns(2));

    const run = await drive(here, ["1"], { resolveBinding: async () => undefined });

    const lines = run.printed.split("\n");
    const headingAt = lines.findIndex((line) => line.includes("From Hub"));
    expect(headingAt).toBeGreaterThan(-1);
    expect(lines[headingAt + 1]).toContain("not available:");
    expect(lines[headingAt + 1]).toContain("keryx hub connect");
    expect(lines.filter((line) => /^\s*\d+\.\s/.test(line))).toHaveLength(1);
    expect(run.choice).toEqual({ kind: "switch", sessionId: mine.id });
  });

  test("the local rows are printed while the Hub's answer is still held back, and the From Hub group follows when it arrives", async () => {
    const here = installation();
    const mine = here.session({ title: "readline local before the Hub answers" });
    mine.write(turns(2));
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    // Resolved when the handler asks the Hub: by then it has printed everything it prints before the Hub's answer.
    let asked: () => void = () => {};
    const hubAsked = new Promise<void>((resolve) => { asked = resolve; });
    const printed: string[] = [];

    const run = drive(here, [""], {
      fetch: (input, init) => { asked(); return held.then(() => direct(input, init)); },
      print: (text) => { printed.push(text); },
    });
    await hubAsked;

    const before = printed.join("");
    expect(before).toContain("readline local before the Hub answers");
    expect(before).not.toContain("From Hub");

    release();
    await run;
    expect(printed.join("")).toContain("From Hub");
  });

  test("a missing token and a Hub that cannot be reached each print their own reason; the local rows stay", async () => {
    const here = installation();
    const mine = here.session({ title: "readline local, Hub down" });
    mine.write(turns(2));
    const wire = syncWire(w.h);
    wire.faults.push({ when: () => true, kind: "before", times: 5 });

    const noToken = await drive(here, ["1"], { env: {} });
    const unreachable = await drive(here, ["1"], { fetch: wire.fetch });

    expect(noToken.printed).toContain("not available: No Hub token found");
    expect(unreachable.printed).toContain("not available: The Hub did not answer");
    for (const run of [noToken, unreachable]) {
      expect(run.printed).not.toContain(w.token.value);
      expect(run.choice).toEqual({ kind: "switch", sessionId: mine.id });
    }
  });

  test("another repository: y/N is asked, naming both repositories, before anything is created; `n` creates nothing and `y` restores", async () => {
    const source = await uploaded(installation(), "readline other repository", { remote: RECORDED_REPOSITORY, branch: "trunk", head: "a".repeat(40), dirty: false });
    const here = installation();
    const elsewhere = async (): Promise<CheckoutGitState> => ({ remote: OTHER_REPOSITORY, branch: "main", head: "b".repeat(40), dirty: false });
    const existedWhenAsked: boolean[] = [];
    const answer = (reply: string) => (): string => {
      existedWhenAsked.push(existsSync(here.dataDir));
      return reply;
    };
    const pick = (printed: string): string => numberOf(printed, "readline other repository");

    const declined = await drive(here, [pick, answer("n")], { collectGitState: elsewhere });

    expect(declined.questions).toHaveLength(2);
    expect(declined.questions[1]).toContain(RECORDED_REPOSITORY);
    expect(declined.questions[1]).toContain(OTHER_REPOSITORY);
    expect(declined.questions[1]).toContain("[y/N]");
    expect(declined.choice).toEqual(NONE);
    expect(existedWhenAsked).toEqual([false]);
    expect(existsSync(here.dataDir)).toBe(false);
    expect(declined.printed).toContain("Nothing was created");

    // The end of input at the question is a no.
    expect((await drive(here, [pick, undefined], { collectGitState: elsewhere })).choice).toEqual(NONE);
    expect(existsSync(here.dataDir)).toBe(false);

    const confirmed = await drive(here, [pick, answer("y")], { collectGitState: elsewhere });

    if (confirmed.choice.kind !== "switch") throw new Error(`expected a session to switch to, got ${JSON.stringify(confirmed.choice)}`);
    expect(existedWhenAsked).toEqual([false, false]);
    expect(sessionsOf(here)).toEqual([confirmed.choice.sessionId]);
    expect(readSessionRestoredFrom(sessionDir(here.cwd, confirmed.choice.sessionId, here.dataDir))).toMatchObject({
      hubSessionId: source.hubSessionId,
      repositoryMismatch: { recorded: RECORDED_REPOSITORY, current: OTHER_REPOSITORY },
    });
  });

  test("a restore the Hub refuses prints the reason, creates nothing and returns nothing", async () => {
    const source = await uploaded(installation(), "readline deleted meanwhile");
    const here = installation();

    const run = await drive(here, [async (printed) => {
      // Between the listing and the choice the owner deletes the Hub copy.
      await forgetHubSession({ binding: w.binding("manual"), env: w.env(), fetch: direct }, source.hubSessionId);
      return numberOf(printed, "readline deleted meanwhile");
    }]);

    expect(run.choice).toEqual(NONE);
    expect(run.printed).toMatch(/deleted from the Hub|not found/);
    expect(existsSync(here.dataDir)).toBe(false);
  });

  test("an empty line, the end of input and a line that is not a number of the list all cancel", async () => {
    await uploaded(installation(), "readline cancel target");
    const here = installation();
    const mine = here.session({ title: "readline cancel local" });
    mine.write(turns(2));
    const before = sessionsOf(here);

    expect((await drive(here, [""])).choice).toEqual(NONE);
    expect((await drive(here, ["   "])).choice).toEqual(NONE);
    expect((await drive(here, [undefined])).choice).toEqual(NONE);
    for (const typed of ["0", "999", "two", "1.5", "-1", "1 2"]) {
      const run = await drive(here, [typed]);
      expect(run.choice).toEqual(NONE);
      expect(run.printed).toContain("No session has that number");
    }
    expect(sessionsOf(here)).toEqual(before);
  });

  test("the open session is marked, and choosing it switches nowhere", async () => {
    const here = installation();
    const open = here.session({ title: "readline open session" });
    open.write(turns(2));

    const run = await drive(here, ["1"], { currentSessionId: open.id, resolveBinding: async () => undefined });

    expect(run.printed.split("\n").find((line) => line.includes("readline open session"))).toContain("(open)");
    expect(run.printed).toContain("already open");
    expect(run.choice).toEqual(NONE);
  });

  test("the Hub rows are capped like the local rows, with a line that counts the rest and names the command that lists them", async () => {
    const bulk = await syncWorld("hub-readline-bulk-");
    const viaBulk: HubSyncFetch = (input, init) => bulk.h.app.fetch(new Request(input, init));
    const writer = installation();
    let uploadedSoFar = 0;
    const uploadUpTo = async (count: number): Promise<void> => {
      for (; uploadedSoFar < count; uploadedSoFar += 1) {
        const local = writer.session({ title: `bulk ${uploadedSoFar}` });
        local.write(turns(2));
        const outcome = await uploadSession({
          sessionDir: local.dir, dataDir: writer.dataDir, binding: { url: origin, projectId: bulk.projectId }, token: () => bulk.token.value,
          installationId: ensureInstallationId(writer.dataDir), machineLabel: "origin-machine", fetch: viaBulk, now: () => new Date(bulk.h.now()),
        });
        if (outcome.kind !== "synced") throw new Error(`the upload did not complete: ${JSON.stringify(outcome)}`);
      }
    };
    const hubRowsOf = (printed: string): string[] => {
      const lines = printed.split("\n");
      return lines.slice(lines.findIndex((line) => line.startsWith("From Hub")) + 1);
    };
    const numbered = (lines: readonly string[]): string[] => lines.filter((line) => /^\s+\d+\. /.test(line));
    try {
      const here = installation();
      const toBulk: Partial<ReadlineSessionsInput> = { env: bulk.env(), resolveBinding: async () => bulk.binding("manual"), fetch: viaBulk };

      await uploadUpTo(READLINE_SESSIONS_HUB_LIMIT + 3);
      const some = await drive(here, [String(READLINE_SESSIONS_HUB_LIMIT + 1)], toBulk);

      const someRows = hubRowsOf(some.printed);
      expect(numbered(someRows)).toHaveLength(READLINE_SESSIONS_HUB_LIMIT);
      expect(someRows[READLINE_SESSIONS_HUB_LIMIT]).toBe("  … and 3 more on the Hub: keryx sessions list --hub");
      // A number past the listed rows names nothing, so a row that was not shown cannot be restored by guessing.
      expect(some.printed).toContain("No session has that number");
      expect(some.choice).toEqual(NONE);
      expect(existsSync(here.dataDir)).toBe(false);

      // More than one page on the Hub: the picker read one page, so the rest is counted as "at least".
      await uploadUpTo(HUB_PICKER_PAGE_ROWS + 3);
      const many = await drive(here, [""], toBulk);

      const manyRows = hubRowsOf(many.printed);
      expect(numbered(manyRows)).toHaveLength(READLINE_SESSIONS_HUB_LIMIT);
      expect(manyRows[READLINE_SESSIONS_HUB_LIMIT]).toBe(`  … and at least ${HUB_PICKER_PAGE_ROWS - READLINE_SESSIONS_HUB_LIMIT} more on the Hub: keryx sessions list --hub`);
    } finally {
      bulk.h.close();
    }
  }, 60_000);

  test("nothing local and nothing to choose on the Hub: both are said and no line is read", async () => {
    const run = await drive(installation(), [], { resolveBinding: async () => undefined });

    expect(run.printed).toContain("No saved sessions in this project.");
    expect(run.printed).toContain("From Hub");
    expect(run.printed).toContain("not available:");
    expect(run.questions).toEqual([]);
    expect(run.choice).toEqual(NONE);
  });
});

// ── The readline loops themselves ───────────────────────────────────────────

const DESCRIPTION: ProviderDescription = {
  capabilities: {
    streaming: true, toolCalls: false, parallelToolCalls: false, structuredOutput: false, reasoningMetadata: false,
    promptCaching: false, vision: false, tokenCounting: false, modelListing: false,
  },
  descriptor: { providerId: "scripted" },
};

/** A provider that answers every request with one line of text and keeps the requests. */
function recordingProvider(): { provider: ProviderPort; requests: NormalizedRequest[] } {
  const requests: NormalizedRequest[] = [];
  return {
    requests,
    provider: {
      describe: () => DESCRIPTION,
      stream: (request, opts) => {
        requests.push({ ...request, messages: [...request.messages] });
        return (async function* (): AsyncGenerator<NormalizedEvent> {
          yield { sequence: 0, attemptId: opts.attemptId, kind: "text_delta", text: "an answer" } as NormalizedEvent;
          yield { sequence: 1, attemptId: opts.attemptId, kind: "model_end" } as NormalizedEvent;
        })();
      },
    },
  };
}

describe("the readline loops", () => {
  const ENV_KEYS = ["KERYX_DATA_DIR", "KERYX_BUS", "KERYX_BUS_POLL_MS", ...CI_ENV_VARS];
  let root: string;
  let cwd: string;
  let savedEnv: Record<string, string | undefined>;
  let savedExitCode: typeof process.exitCode;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "keryx-readline-sessions-loop-"));
    cwd = path.join(root, "repo");
    mkdirSync(cwd, { recursive: true });
    savedEnv = {};
    for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
    savedExitCode = process.exitCode;
    process.env.KERYX_DATA_DIR = path.join(root, "data");
    process.env.KERYX_BUS = "off";
    delete process.env.KERYX_BUS_POLL_MS;
    for (const key of CI_ENV_VARS) delete process.env[key];
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) delete process.env[key];
      else process.env[key] = savedEnv[key];
    }
    process.exitCode = savedExitCode ?? 0;
    rmSync(root, { recursive: true, force: true });
  });

  const port = (): MetaprojectPort => ({
    searchCode: async ({ pattern }) => ({ pattern, output: "", isError: false }),
    graphAffected: async ({ target }) => ({ target, affected: [] }),
    graphQuery: async ({ query }) => (query === "orphans" ? { query, orphans: [] } : { query, cycles: [] }),
    memorySearch: async ({ query }) => ({ query, hits: [] }),
    readWiki: async ({ path: p }) => ({ path: p, content: "", isError: false }),
    describeContext: async () => ({ root: cwd, graphNodes: 0, graphEdges: 0, hasWikiIndex: false }),
  });

  /** Drives the real agent loop; a line may be worked out from what was printed so far. */
  async function agentRepl(typed: Typed[], provider: ProviderPort, leaseBox?: { current: SessionLeaseHandle | undefined }, enabled = true): Promise<string> {
    const out: string[] = [];
    const lines = (async function* (): AsyncIterable<string> {
      for (const next of typed) yield typeof next === "function" ? await next(out.join("")) : (next ?? "");
    })();
    await runAgentRepl(
      lines,
      { printPrompt: () => {}, safeBoundary: undefined, write: (text) => { out.push(text); } },
      { providerId: "scripted", modelId: "m", systemInstruction: "sys", provider, tools: [], idSeq: () => randomUUID() } as unknown as AgentDeps,
      port(),
      { cwd, enabled, ...(leaseBox !== undefined ? { leaseBox } : {}) },
      undefined,
      undefined,
      undefined,
      path.join(root, "config"),
    );
    return out.join("");
  }

  /** A session of the checkout, written by the store into the test's data directory. */
  function stored(title: string, label: string, restoredFrom?: SessionRestoredFrom): string {
    const created = createSession({ cwd, title, ...(restoredFrom !== undefined ? { restoredFrom } : {}) });
    return persistHistory(created, turns(4, label), { archive: turns(4, label) }).summary.id;
  }

  const sessionIdOf = (lease: SessionLeaseHandle | undefined): string => {
    if (lease === undefined) throw new Error("the loop holds no session lease");
    return path.basename(path.dirname(lease.lockPath));
  };

  test("/sessions is in the agent loop's help", () => {
    expect(readlineAgentHelpText()).toContain("/sessions");
    expect(readlineAgentHelpText()).not.toContain("/resume");
  });

  test("the agent loop: /sessions prints the local sessions and the From Hub group, and a number switches the loop to that session", async () => {
    const earlier = stored("Earlier work", "earlier line");
    const leaseBox: { current: SessionLeaseHandle | undefined } = { current: undefined };
    const model = recordingProvider();
    let openedFirst = "";

    const output = await agentRepl(
      [
        () => { openedFirst = sessionIdOf(leaseBox.current); return "/sessions"; },
        (printed) => numberOf(printed, "Earlier work"),
        "and what came before?",
        "/exit",
      ],
      model.provider,
      leaseBox,
    );

    expect(openedFirst).not.toBe(earlier);
    expect(output).toContain("From Hub");
    expect(output).toContain("not available:");
    expect(output).toContain(`Resumed session ${shortSessionId(earlier)} · Earlier work`);
    expect(output).not.toContain("Unknown command");
    // The next turn runs in the session that was chosen: its history is what the model is sent, and where the turn is kept.
    expect(model.requests).toHaveLength(1);
    const sent = (model.requests[0]?.messages ?? []).map((message) => message.content);
    expect(sent.slice(0, 4)).toEqual(turns(4, "earlier line").map((line) => line.content));
    expect(sent.at(-1)).toBe("and what came before?");
    const kept = loadContext(cwd, earlier).map((line) => line.content);
    expect(kept.slice(0, 4)).toEqual(turns(4, "earlier line").map((line) => line.content));
    expect(kept).toContain("and what came before?");
    expect(kept.at(-1)).toBe("an answer");
    expect(loadContext(cwd, openedFirst).map((line) => line.content)).not.toContain("and what came before?");
  });

  test("the agent loop: an empty line at the list keeps the open session, and the next line is a normal turn in it", async () => {
    stored("Earlier work", "earlier line");
    const leaseBox: { current: SessionLeaseHandle | undefined } = { current: undefined };
    const model = recordingProvider();
    let openedFirst = "";

    const output = await agentRepl([() => { openedFirst = sessionIdOf(leaseBox.current); return "/sessions"; }, "", "still here?", "/exit"], model.provider, leaseBox);

    expect(output).not.toContain("Resumed session");
    expect(model.requests[0]?.messages.at(-1)?.content).toBe("still here?");
    expect(model.requests[0]?.messages.map((message) => message.content)).not.toContain("earlier line 0");
    expect(loadContext(cwd, openedFirst).map((line) => line.content)).toContain("still here?");
  });

  test("the agent loop without persistent sessions says so and reads no line", async () => {
    const model = recordingProvider();
    const output = await agentRepl(["/sessions", "/exit"], model.provider, undefined, false);
    expect(output).toContain("No persistent session");
    expect(output).not.toContain("From Hub");
    expect(model.requests).toEqual([]);
  });

  test("chat mode: the first line typed in a restored session is sent with the origin note once, right before it; the second line adds none", async () => {
    const restoredFrom: SessionRestoredFrom = {
      hubUrl: "https://hub.example.test", hubSessionId: "hub-session-1", generation: 0, seq: 4,
      originMachineLabel: "origin-machine", originProjectPath: "/work/origin-repo",
      git: { remote: "git.example.test/org/repo", branch: "trunk", head: "a".repeat(40), dirty: false },
      restoredAt: NOW, withheldOutputs: 0, notePending: true,
    };
    const restored = stored("Restored", "restored line", restoredFrom);
    const model = recordingProvider();
    const deps: ShellDeps = {
      makeProvider: () => model.provider,
      clock: () => NOW,
      idSeq: () => randomUUID(),
      initial: { provider: "scripted", model: "m" },
      session: { cwd, resumeId: restored },
    };
    const lines = (async function* (): AsyncIterable<string> {
      yield "Where did we stop?";
      yield "And then?";
      yield "/exit";
    })();

    await runShell({ lines, write: () => {} }, deps);

    const isNote = (content: string): boolean => content.includes("restored from the Team Hub");
    expect(model.requests).toHaveLength(2);
    const first = model.requests[0]?.messages ?? [];
    expect(first.filter((message) => isNote(message.content))).toHaveLength(1);
    expect(first.at(-1)?.content).toBe("Where did we stop?");
    expect(first.at(-2)).toMatchObject({ role: "user", provenance: "harness", injected: true });
    expect(isNote(first.at(-2)?.content ?? "")).toBe(true);
    expect(first.at(-3)?.content).toContain(`- Origin machine: "origin-machine"`);
    expect(first.slice(0, 4).map((message) => message.content)).toEqual(turns(4, "restored line").map((line) => line.content));
    const second = model.requests[1]?.messages ?? [];
    expect(second.filter((message) => isNote(message.content))).toHaveLength(1);
    expect(second.at(-1)?.content).toBe("And then?");
    expect(readSessionRestoredFrom(sessionDir(cwd, restored))?.notePending).toBeUndefined();
    // The note is kept with the conversation, once.
    expect(loadContext(cwd, restored).filter((line) => isNote(line.content))).toHaveLength(1);
  });

  test("chat mode: a session that was not restored is sent no note", async () => {
    const plain = stored("Written here", "local line");
    const model = recordingProvider();
    const lines = (async function* (): AsyncIterable<string> {
      yield "Hello again";
      yield "/exit";
    })();

    await runShell({ lines, write: () => {} }, { makeProvider: () => model.provider, clock: () => NOW, idSeq: () => randomUUID(), initial: { provider: "scripted", model: "m" }, session: { cwd, resumeId: plain } });

    expect(model.requests[0]?.messages.map((message) => message.content)).toEqual([...turns(4, "local line").map((line) => line.content), "Hello again"]);
  });
});
