// The recording machinery of the assistant scenarios (AV-1.3): the writer `--record` uses, with a fake provider in place
// of a live one, and the drift check that makes a stale recording fail with the way to refresh it.

import { afterEach, expect, test } from "bun:test";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { NormalizedEvent, NormalizedRequest, ProviderPort } from "../../../src/harness/provider/types";
import { startWorld } from "./harness";
import { RECORDINGS_DIR, fingerprintOf, metaFile, readFingerprint, readRounds, recordCommand, recordingFile, recordingWriter, replayProvider } from "./recording";

const scratch: string[] = [];
function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "keryx-recording-test-"));
  scratch.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of scratch.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function request(over: Partial<NormalizedRequest> = {}): NormalizedRequest {
  return {
    providerId: "p",
    modelId: "m",
    systemInstruction: "You are the assistant. Control nudge marker: [keryx shell — control nudge · aB3dE5gH7jK9]",
    messages: [],
    tools: [
      { name: "ask_user", inputSchema: { type: "object" } },
      { name: "keryx_query", inputSchema: { type: "object" } },
    ],
    budget: { maxOutputTokens: 100, runReservation: 100 },
    stream: true,
    requestId: "r",
    parentRunId: "p",
    ...over,
  };
}

/** A provider that streams the given rounds in order, the way a live one streams events (with sequence and attempt id). */
function scriptedLive(rounds: readonly (readonly Partial<NormalizedEvent>[])[]): ProviderPort {
  let call = 0;
  return {
    describe: () => ({ capabilities: {} as never, descriptor: { providerId: "live" } }),
    stream: (_request, opts) => {
      const events = rounds[call] ?? [];
      call += 1;
      return (async function* () {
        let sequence = 0;
        for (const event of events) yield { sequence: sequence++, attemptId: opts.attemptId, ...event } as NormalizedEvent;
      })();
    },
  };
}

async function drain(provider: ProviderPort, req: NormalizedRequest): Promise<NormalizedEvent[]> {
  const out: NormalizedEvent[] = [];
  for await (const event of provider.stream(req, { attemptId: "a1" })) out.push(event);
  return out;
}

test("the recording writer keeps one line per model call, with only the events a replay needs, and the fingerprint of the first request", async () => {
  const dir = tempDir();
  const recorder = recordingWriter({
    scenario: "demo",
    dir,
    live: scriptedLive([
      [
        { kind: "reasoning_delta", text: "thinking…" },
        { kind: "tool_call_start", toolCallId: "c1", toolName: "keryx_query" },
        { kind: "tool_call_delta", toolCallId: "c1", inputDelta: '{"project"' },
        { kind: "tool_call_end", toolCallId: "c1", input: '{"project":"alpha","argv":["flow","list"]}' },
        { kind: "model_end" },
      ],
      [{ kind: "text_delta", text: "Two flows." }, { kind: "usage_update", usage: { inputTokens: 5, outputTokens: 2 } }, { kind: "model_end", unknownExtensions: { "x.trace": "t" } }],
    ]),
  });
  // The chat sees the live events unchanged…
  const first = await drain(recorder.provider, request());
  expect(first.map((event) => event.kind)).toEqual(["reasoning_delta", "tool_call_start", "tool_call_delta", "tool_call_end", "model_end"]);
  await drain(recorder.provider, request({ messages: [{ role: "user", content: "next" } as never] }));
  recorder.save();

  // …and the file holds the replayable part, one line per call, in the format `readRounds` reads.
  const lines = readFileSync(recordingFile("demo", dir), "utf8").trimEnd().split("\n");
  expect(lines).toHaveLength(2);
  expect(readRounds(recordingFile("demo", dir))).toEqual([
    [
      { kind: "tool_call_start", toolCallId: "c1", toolName: "keryx_query" },
      { kind: "tool_call_end", toolCallId: "c1", input: '{"project":"alpha","argv":["flow","list"]}' },
      { kind: "model_end" },
    ],
    [{ kind: "text_delta", text: "Two flows." }, { kind: "usage_update", usage: { inputTokens: 5, outputTokens: 2 } }, { kind: "model_end" }],
  ]);
  expect(readFingerprint("demo", dir)).toEqual(fingerprintOf(request()));
  expect(readFingerprint("demo", dir)?.tools).toEqual(["ask_user", "keryx_query"]);
});

test("a recording written by the writer replays to the same events, and fits the request it was recorded from", async () => {
  const dir = tempDir();
  const recorder = recordingWriter({ scenario: "roundtrip", dir, live: scriptedLive([[{ kind: "text_delta", text: "Hello." }, { kind: "model_end" }]]) });
  await drain(recorder.provider, request());
  recorder.save();

  const replay = replayProvider({ scenario: "roundtrip", rounds: readRounds(recordingFile("roundtrip", dir)), expected: readFingerprint("roundtrip", dir) });
  const events = await drain(replay.provider, request());
  expect(events.map((event) => ({ kind: event.kind, text: event.text }))).toEqual([
    { kind: "text_delta", text: "Hello." },
    { kind: "model_end", text: undefined },
  ]);
  expect(replay.drifts).toEqual([]);
});

test("the writer refuses to save a recording of a scenario whose model was never called", () => {
  const recorder = recordingWriter({ scenario: "silent", dir: tempDir(), live: scriptedLive([]) });
  expect(() => recorder.save()).toThrow('scenario "silent": the live model was never called');
});

test("the fingerprint ignores what differs per run (the chat's random marker, the world's temp folder) and sees real prompt changes", () => {
  const base = fingerprintOf(request({ systemInstruction: "Work in /tmp/w1 · [keryx shell — control nudge · AAAAAAAAAAAA]" }), ["/tmp/w1"]);
  const other = fingerprintOf(request({ systemInstruction: "Work in /tmp/w2 · [keryx shell — control nudge · BBBBBBBBBBBB]" }), ["/tmp/w2"]);
  expect(other).toEqual(base);
  expect(fingerprintOf(request({ systemInstruction: "Work in /tmp/w1 and be brief · [keryx shell — control nudge · AAAAAAAAAAAA]" }), ["/tmp/w1"]).sha).not.toBe(base.sha);
  expect(fingerprintOf(request({ tools: [{ name: "ask_user", inputSchema: { type: "object", required: ["question"] } }] })).sha).not.toBe(fingerprintOf(request()).sha);
});

test("a replay that outlives its recording, or whose prompt or tools changed, says which scenario to refresh and how", async () => {
  const rounds = [[{ kind: "text_delta" as const, text: "Hi." }, { kind: "model_end" as const }]];
  const expected = fingerprintOf(request());

  // More model calls than recorded rounds.
  const overrun = replayProvider({ scenario: "demo", rounds, expected });
  await drain(overrun.provider, request());
  const extra = await drain(overrun.provider, request());
  expect(extra.map((event) => event.kind)).toEqual(["provider_error"]);
  expect(overrun.drifts).toHaveLength(1);
  expect(overrun.drifts[0]).toContain('scenario "demo"');
  expect(overrun.drifts[0]).toContain("asked 2 times but the recording has 1 rounds");
  expect(overrun.drifts[0]).toContain(recordCommand("demo"));
  expect(recordCommand("demo")).toBe("bun run scenarios:assistant --record demo");

  // The system prompt changed.
  const changedPrompt = replayProvider({ scenario: "demo", rounds, expected });
  await drain(changedPrompt.provider, request({ systemInstruction: "A different prompt." }));
  expect(changedPrompt.drifts[0]).toContain("the system prompt or the tools changed");
  expect(changedPrompt.drifts[0]).toContain(recordCommand("demo"));

  // A tool the recording calls is gone.
  const toolRounds = [[{ kind: "tool_call_start" as const, toolCallId: "c", toolName: "keryx_query" }, { kind: "model_end" as const }]];
  const removedTool = replayProvider({ scenario: "demo", rounds: toolRounds });
  await drain(removedTool.provider, request({ tools: [{ name: "ask_user", inputSchema: {} }] }));
  expect(removedTool.drifts[0]).toContain("calls keryx_query, which the chat no longer offers");
});

test("a scenario whose recording no longer matches fails with the scenario's name and the command that refreshes it", async () => {
  // A copy of a real recording with a fingerprint of some other prompt.
  const dir = tempDir();
  copyFileSync(recordingFile("telegram-question", RECORDINGS_DIR), recordingFile("telegram-question", dir));
  writeFileSync(metaFile("telegram-question", dir), JSON.stringify({ sha: "0".repeat(64), tools: ["ask_user"] }), "utf8");

  const world = await startWorld({ scenario: "telegram-question", recordingsDir: dir });
  const { promptId } = await world.ownerSaysInTelegram("how many tests fail?");
  await world.turnEnded(promptId);
  let failure: unknown;
  try {
    await world.stop();
  } catch (error) {
    failure = error;
  }
  expect(failure).toBeInstanceOf(Error);
  expect((failure as Error).message).toContain('scenario "telegram-question"');
  expect((failure as Error).message).toContain("bun run scenarios:assistant --record telegram-question");
}, 20_000);
