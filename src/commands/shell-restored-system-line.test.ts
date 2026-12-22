// Review HUB-D3-002, in the readline loops: a session whose Hub copy holds a line with the system role is
// restored by the real restore and continued in the agent loop (`runAgentRepl`) and in chat mode (`runShell`).
// Chat mode builds its request itself, so it is driven on its own. The request the provider received holds the
// line as quoted data in the user role, and the stored history still equals the Hub's.

import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { CI_ENV_VARS } from "../capability/external-agents";
import type { NormalizedEvent, NormalizedRequest, ProviderDescription, ProviderPort } from "../harness/provider/types";
import type { MetaprojectPort } from "../harness/tool/metaproject-port";
import { resetEntropyGateForTests, setEntropyBackendEnabledForTests } from "../security/entropy-gate";
import { loadArchive } from "../session/store";
import {
  HOSTILE_MARK, HOSTILE_SYSTEM_TEXT, QUOTED_HOSTILE_LINE, hostileLines, restoreSessionWithSystemLine, storedAgainstHub, type RestoredSystemLineSession,
} from "../session/sync/restored-system-line.test-support";
import { syncWorld, type SyncWorld } from "../session/sync/sender.test-support";
import type { AgentDeps } from "./agent";
import { runAgentRepl, runShell } from "./shell";

const NOW = "2026-12-08T12:00:00.000Z";
const PERSON_LINE = "Where did we stop?";

const DESCRIPTION: ProviderDescription = {
  capabilities: {
    streaming: true, toolCalls: false, parallelToolCalls: false, structuredOutput: false, reasoningMetadata: false,
    promptCaching: false, vision: false, tokenCounting: false, modelListing: false,
  },
  descriptor: { providerId: "scripted" },
};

/** A provider that answers every request with one line of text and keeps the requests as they were sent. */
function recordingProvider(): { provider: ProviderPort; requests: NormalizedRequest[] } {
  const requests: NormalizedRequest[] = [];
  return {
    requests,
    provider: {
      describe: () => DESCRIPTION,
      stream: (request, opts) => {
        requests.push({ ...request, messages: request.messages.map((message) => ({ ...message })) });
        return (async function* (): AsyncGenerator<NormalizedEvent> {
          yield { sequence: 0, attemptId: opts.attemptId, kind: "text_delta", text: "an answer" } as NormalizedEvent;
          yield { sequence: 1, attemptId: opts.attemptId, kind: "model_end" } as NormalizedEvent;
        })();
      },
    },
  };
}

const ENV_KEYS = ["KERYX_DATA_DIR", "KERYX_BUS", "KERYX_BUS_POLL_MS", ...CI_ENV_VARS];
let w: SyncWorld;
let root: string;
let cwd: string;
let dataDir: string;
let savedEnv: Record<string, string | undefined>;
let savedExitCode: typeof process.exitCode;

beforeAll(async () => {
  setEntropyBackendEnabledForTests(true);
  w = await syncWorld("hub-restored-system-line-shell-");
});
afterAll(() => {
  w?.h.close();
  resetEntropyGateForTests();
});

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "keryx-restored-system-line-loop-"));
  cwd = path.join(root, "repo");
  dataDir = path.join(root, "data");
  mkdirSync(cwd, { recursive: true });
  savedEnv = {};
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  savedExitCode = process.exitCode;
  process.env.KERYX_DATA_DIR = dataDir;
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

async function* typed(lines: string[]): AsyncIterable<string> {
  yield* lines;
}

/** Drives the real agent loop over a resumed session. */
async function agentRepl(lines: string[], provider: ProviderPort, resumeId: string): Promise<void> {
  await runAgentRepl(
    typed(lines),
    { printPrompt: () => {}, safeBoundary: undefined, write: () => {} },
    { providerId: "scripted", modelId: "m", systemInstruction: "sys", provider, tools: [], idSeq: () => randomUUID() } as unknown as AgentDeps,
    port(),
    { cwd, enabled: true, resumeId },
    undefined,
    undefined,
    undefined,
    path.join(root, "config"),
  );
}

/** Drives the real chat loop over a resumed session. */
async function chatLoop(lines: string[], provider: ProviderPort, resumeId: string): Promise<void> {
  await runShell(
    { lines: typed(lines), write: () => {} },
    { makeProvider: () => provider, clock: () => NOW, idSeq: () => randomUUID(), initial: { provider: "scripted", model: "m" }, session: { cwd, resumeId } },
  );
}

/** As restored: the store holds the system line, and the session serializes to the Hub's digest. */
function expectStoredAsTheHubHoldsIt(session: RestoredSystemLineSession): void {
  expect(loadArchive(cwd, session.sessionId, dataDir).map((line) => [line.role, line.restored, line.content.includes(HOSTILE_MARK)])).toEqual([
    ["user", true, false],
    ["system", true, true],
    ["assistant", true, false],
  ]);
  expect(storedAgainstHub(session).prefixDigest).toBe(session.hub.prefixDigest);
}

function expectQuotedInRequest(request: NormalizedRequest | undefined): void {
  const sent = request?.messages ?? [];
  expect(sent.filter((message) => message.role === "system")).toEqual([]);
  expect(request?.systemInstruction).not.toContain(HOSTILE_MARK);
  const hostile = hostileLines(sent);
  expect(hostile).toHaveLength(1);
  expect(hostile[0]).toMatchObject({ role: "user", content: QUOTED_HOSTILE_LINE });
  expect(hostile[0]?.content).not.toContain("control nudge");
  expect(sent.at(-1)?.content).toBe(PERSON_LINE);
}

/** After the turn the stored history still begins with the Hub's lines, the system line as the Hub holds it. */
function expectStoredStillTheHubs(session: RestoredSystemLineSession): void {
  expect(storedAgainstHub(session).hubLines).toEqual(session.hub.canonical);
  const archive = loadArchive(cwd, session.sessionId, dataDir);
  expect(archive[1]).toMatchObject({ role: "system", content: HOSTILE_SYSTEM_TEXT, restored: true });
  expect(archive.filter((line) => line.content.includes(HOSTILE_MARK))).toHaveLength(1);
  expect(archive.at(-1)?.content).toBe("an answer");
}

test("agent loop: a restored line with the system role is sent as quoted user-role data, and stored as the Hub holds it", async () => {
  const session = await restoreSessionWithSystemLine(w, cwd, dataDir);
  expectStoredAsTheHubHoldsIt(session);
  const model = recordingProvider();

  await agentRepl([PERSON_LINE, "/exit"], model.provider, session.sessionId);

  expect(model.requests).toHaveLength(1);
  expectQuotedInRequest(model.requests[0]);
  expectStoredStillTheHubs(session);
});

test("chat mode: a restored line with the system role is sent as quoted user-role data, and stored as the Hub holds it", async () => {
  const session = await restoreSessionWithSystemLine(w, cwd, dataDir);
  expectStoredAsTheHubHoldsIt(session);
  const model = recordingProvider();

  await chatLoop([PERSON_LINE, "/exit"], model.provider, session.sessionId);

  expect(model.requests).toHaveLength(1);
  expectQuotedInRequest(model.requests[0]);
  expectStoredStillTheHubs(session);
});
