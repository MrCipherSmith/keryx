// Review HUB-D3-002, through the agent server: a session whose Hub copy holds a line with the system role is
// restored by the real restore, loaded over the wire and given one prompt. The request the scripted provider
// received holds that line as quoted data in the user role, the client is shown the same text on replay, and
// the stored history still equals the Hub's.

import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { NormalizedRequest, ProviderPort } from "../harness/provider/types";
import { resetEntropyGateForTests, setEntropyBackendEnabledForTests } from "../security/entropy-gate";
import { loadArchive } from "../session/store";
import {
  EARLIER_QUESTION, HOSTILE_MARK, HOSTILE_SYSTEM_TEXT, QUOTED_HOSTILE_LINE, hostileLines, restoreSessionWithSystemLine, storedAgainstHub,
} from "../session/sync/restored-system-line.test-support";
import { syncWorld, type SyncWorld } from "../session/sync/sender.test-support";
import { loadAcpFixtureProvider } from "./fixture-provider";
import { ACP_AGENT_METHODS } from "./protocol";
import { shellHarness, textRound, updates, type ShellHarness } from "./shell-profile.test-helpers";

const TIMEOUT_MS = 30_000;
const PERSON_LINE = "Where did we stop?";

let w: SyncWorld;
const open: ShellHarness[] = [];

beforeAll(async () => {
  setEntropyBackendEnabledForTests(true);
  w = await syncWorld("hub-restored-system-line-acp-");
});
afterAll(() => {
  w?.h.close();
  resetEntropyGateForTests();
});
afterEach(async () => {
  for (const h of open.splice(0)) await h.end();
});

/** A provider that answers with one line of text and keeps every request as it was sent. */
function recordingProvider(): { provider: ProviderPort; requests: NormalizedRequest[] } {
  const file = path.join(tmpdir(), `keryx-acp-restored-system-line-${process.pid}-${Math.random().toString(36).slice(2)}.json`);
  writeFileSync(file, JSON.stringify({ turns: [textRound("an answer")] }), "utf8");
  const scripted = loadAcpFixtureProvider(file);
  const requests: NormalizedRequest[] = [];
  return {
    requests,
    provider: {
      ...scripted,
      describe: () => scripted.describe(),
      stream: (request, options) => {
        requests.push({ ...request, messages: request.messages.map((message) => ({ ...message })) });
        return scripted.stream(request, options);
      },
    },
  };
}

async function load(h: ShellHarness, sessionId: string): Promise<string[]> {
  const before = h.frames.length;
  const id = h.request(ACP_AGENT_METHODS.sessionLoad, { sessionId, cwd: h.projectDir, mcpServers: [] });
  expect((await h.waitFor((f) => f.id === id && f.method === undefined)).error).toBeUndefined();
  return updates(h.frames.slice(before), "user_message_chunk").map((update) => String((update.content as { text?: unknown } | undefined)?.text ?? ""));
}

test.each(["editor", "shell"] as const)(
  "%s profile: a restored line with the system role is sent as quoted user-role data, shown on replay, and stored as the Hub holds it",
  async (profile) => {
    const { provider, requests } = recordingProvider();
    const h = shellHarness({ profile, serverOptions: { provider } });
    open.push(h);
    await h.initialize();
    const dataDir = path.join(h.projectDir, "data");
    const session = await restoreSessionWithSystemLine(w, h.projectDir, dataDir);
    // As restored: the store holds the system line, and the session serializes to the Hub's digest.
    expect(loadArchive(h.projectDir, session.sessionId, dataDir).map((line) => [line.role, line.restored, line.content.includes(HOSTILE_MARK)])).toEqual([
      ["user", true, false],
      ["system", true, true],
      ["assistant", true, false],
    ]);
    expect(storedAgainstHub(session).prefixDigest).toBe(session.hub.prefixDigest);

    // The person is shown what the model will read: the same quoted text, after their own earlier message.
    expect(await load(h, session.sessionId)).toEqual([EARLIER_QUESTION, QUOTED_HOSTILE_LINE]);

    const promptId = h.prompt(session.sessionId, PERSON_LINE);
    expect((await h.waitFor((f) => f.id === promptId && f.method === undefined)).error).toBeUndefined();

    expect(requests).toHaveLength(1);
    const sent = requests[0]?.messages ?? [];
    expect(sent.filter((message) => message.role === "system")).toEqual([]);
    expect(requests[0]?.systemInstruction).not.toContain(HOSTILE_MARK);
    const hostile = hostileLines(sent);
    expect(hostile).toHaveLength(1);
    expect(hostile[0]).toMatchObject({ role: "user", content: QUOTED_HOSTILE_LINE });
    expect(hostile[0]?.content).not.toContain("control nudge");
    expect(sent.at(-1)?.content).toContain(PERSON_LINE);

    // After the turn the stored history still begins with the Hub's lines, the system line as the Hub holds it.
    expect(storedAgainstHub(session).hubLines).toEqual(session.hub.canonical);
    const archive = loadArchive(h.projectDir, session.sessionId, dataDir);
    expect(archive[1]).toMatchObject({ role: "system", content: HOSTILE_SYSTEM_TEXT, restored: true });
    expect(archive.filter((line) => line.content.includes(HOSTILE_MARK))).toHaveLength(1);
  },
  TIMEOUT_MS,
);
