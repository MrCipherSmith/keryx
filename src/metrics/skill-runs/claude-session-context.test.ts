// Flow 570 T9: the context of the running session, read from the end of its transcript.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { readSessionContext } from "./claude-session-context";

const ID = "1f0e2d3c-4b5a-4978-8695-a4b3c2d1e0f9";

let configDir = "";
beforeEach(() => {
  configDir = mkdtempSync(path.join(tmpdir(), "keryx-session-context-"));
});
afterEach(() => {
  rmSync(configDir, { recursive: true, force: true });
});

interface TurnOptions {
  readonly model?: string;
  readonly sidechain?: boolean;
  readonly text?: string;
}

/** An assistant line whose context is `input + 100 (cache read) + 10 (cache write)`. */
function turn(input: number, options: TurnOptions = {}): string {
  return JSON.stringify({
    type: "assistant",
    ...(options.sidechain === true && { isSidechain: true }),
    message: {
      id: `msg_${input}`,
      model: options.model ?? "model-x",
      usage: { input_tokens: input, cache_read_input_tokens: 100, cache_creation_input_tokens: 10, output_tokens: 7 },
      content: [{ type: "text", text: options.text ?? "hello" }],
    },
  });
}

const user = (text: string): string => JSON.stringify({ type: "user", message: { content: text } });

function transcript(content: string, folder = "-some-project", modifiedAt?: Date): string {
  const dir = path.join(configDir, "projects", folder);
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${ID}.jsonl`);
  writeFileSync(file, content);
  if (modifiedAt !== undefined) utimesSync(file, modifiedAt, modifiedAt);
  return file;
}

const read = (firstPieceBytes?: number) =>
  readSessionContext({ configDir, sessionId: ID, ...(firstPieceBytes !== undefined && { firstPieceBytes }) });

describe("readSessionContext", () => {
  test("adds input, cache read and cache write of the last model turn", async () => {
    transcript([turn(1000), user("more"), turn(2000), user("and more")].join("\n") + "\n");
    expect(await read()).toEqual({ ok: true, tokens: 2110 });
  });

  test("after a compaction the smaller context of the last turn counts", async () => {
    const summary = JSON.stringify({ type: "system", subtype: "compact_boundary" });
    transcript([turn(500_000), summary, user("summary"), turn(30_000)].join("\n"));
    expect(await read()).toEqual({ ok: true, tokens: 30_110 });
  });

  test("sidechain and synthetic turns are skipped", async () => {
    transcript([turn(4000), turn(9000, { sidechain: true }), turn(8000, { model: "<synthetic>" })].join("\n"));
    expect(await read()).toEqual({ ok: true, tokens: 4110 });
  });

  test("a turn without usage, or with an empty one, is passed over", async () => {
    const bare = JSON.stringify({ type: "assistant", message: { model: "model-x", content: [] } });
    const zero = JSON.stringify({ type: "assistant", message: { model: "model-x", usage: {}, content: [] } });
    const noMessage = JSON.stringify({ type: "assistant" });
    transcript([turn(4000), bare, zero, noMessage].join("\n"));
    expect(await read()).toEqual({ ok: true, tokens: 4110 });
  });

  test("a message larger than the first piece is read whole, and so is one before a long tail", async () => {
    transcript([user("start"), turn(5000, { text: "é".repeat(20_000) }), user("x".repeat(3000))].join("\n") + "\n");
    expect(await read(64)).toEqual({ ok: true, tokens: 5110 });
  });

  test("a damaged or cut last line is skipped", async () => {
    transcript(`${turn(6000)}\n${turn(7000).slice(0, 60)}`);
    expect(await read()).toEqual({ ok: true, tokens: 6110 });
  });

  test("the transcript is found in any project folder, the newest when several hold one", async () => {
    const older = new Date("2026-01-01T00:00:00Z");
    const newer = new Date("2026-02-01T00:00:00Z");
    // Both orders, so neither the first nor the last folder listed can win by its place.
    transcript(turn(100), "-a", older);
    transcript(turn(200), "-b", newer);
    expect(await read()).toEqual({ ok: true, tokens: 310 });
    transcript(turn(100), "-a", newer);
    transcript(turn(200), "-b", older);
    expect(await read()).toEqual({ ok: true, tokens: 210 });
  });

  test("no usage anywhere is unknown", async () => {
    transcript([user("only the user"), "not json"].join("\n"));
    expect(await read(16)).toEqual({ ok: false, reason: "no-usage" });
  });

  test("an empty transcript is unknown", async () => {
    transcript("");
    expect(await read()).toEqual({ ok: false, reason: "no-usage" });
  });

  test("no projects folder, or no file for the id, is no-transcript", async () => {
    expect(await read()).toEqual({ ok: false, reason: "no-transcript" });
    mkdirSync(path.join(configDir, "projects", "-empty"), { recursive: true });
    writeFileSync(path.join(configDir, "projects", "stray-file"), "");
    expect(await read()).toEqual({ ok: false, reason: "no-transcript" });
  });

  test("a folder in place of the transcript is unreadable", async () => {
    mkdirSync(path.join(configDir, "projects", "-p", `${ID}.jsonl`), { recursive: true });
    expect(await read()).toEqual({ ok: false, reason: "unreadable" });
  });

  test.skipIf(process.platform === "win32")("a pipe in place of the transcript is unreadable and does not block", async () => {
    const dir = path.join(configDir, "projects", "-p");
    mkdirSync(dir, { recursive: true });
    expect(spawnSync("mkfifo", [path.join(dir, `${ID}.jsonl`)]).status).toBe(0);
    expect(await read()).toEqual({ ok: false, reason: "unreadable" });
  });

  // Root and Windows ignore these modes.
  const modesHold = process.platform !== "win32" && process.getuid?.() !== 0;
  for (const [what, blocked] of [
    ["a transcript", ["projects", "-p", `${ID}.jsonl`]],
    ["a project folder", ["projects", "-p"]],
    ["the projects folder", ["projects"]],
  ] as const) {
    test.skipIf(!modesHold)(`${what} without read permission is unreadable`, async () => {
      transcript(turn(100), "-p");
      const target = path.join(configDir, ...blocked);
      chmodSync(target, 0o000);
      try {
        expect(await read()).toEqual({ ok: false, reason: "unreadable" });
      } finally {
        chmodSync(target, 0o700); // so that the cleanup can remove it
      }
    });
  }

  test("only a UUID is accepted as the id", async () => {
    transcript(turn(100));
    for (const sessionId of [undefined, ""]) {
      expect(await readSessionContext({ configDir, sessionId })).toEqual({ ok: false, reason: "no-session-id" });
    }
    const hostile = [`../-some-project/${ID}`, "*", `${ID}\n`, ` ${ID}`, `${ID}/..`, "a".repeat(36)];
    for (const sessionId of hostile) {
      expect(await readSessionContext({ configDir, sessionId })).toEqual({ ok: false, reason: "invalid-session-id" });
    }
  });
});
