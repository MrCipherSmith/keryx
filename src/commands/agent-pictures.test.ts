// A picture the model opens with `read_file`: it is in every later request, it survives a restart of the session, and it
// goes when its result is cleared.

import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PNG } from "../harness/images/sample-images.test-support";
import { builtinReadOnlyTools } from "../harness/tool/builtin/interactive-tools";
import type { NormalizedMessage } from "../harness/provider/types";
import { planPrune, pruneToolOutputs } from "../session/prune";
import { createSession, loadContext, persistHistory } from "../session/store";
import { runAgentTurn } from "./agent";
import { callRound, makeDeps, okReply, scriptedProvider } from "./agent.test-helpers";

let root: string;
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), "agent-pictures-"));
  writeFileSync(path.join(root, "shot.png"), PNG);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const picturesOf = (messages: readonly NormalizedMessage[]) => messages.flatMap((message) => message.images ?? []);

async function turn(history: NormalizedMessage[], sessionDir: string | undefined, line: string, script = [callRound("c1", "read_file", JSON.stringify({ path: "shot.png" })), [...okReply]]) {
  const { provider, requests } = scriptedProvider(script);
  const options = sessionDir === undefined ? undefined : { slateSession: { dir: sessionDir, cwd: root, opened: true } };
  await runAgentTurn({ write: () => {}, onSystem: () => {} }, makeDeps(provider, { tools: builtinReadOnlyTools(root) }), history, line, options);
  return requests;
}

test("the model is sent the picture, also after the session is loaded again and the file is gone", async () => {
  const dataDir = path.join(root, "data");
  const handle = createSession({ cwd: root, dataDir, provider: "p", model: "m" });
  const history: NormalizedMessage[] = [];
  const requests = await turn(history, handle.dir, "what is on shot.png?");
  expect(picturesOf(requests[0]!.messages)).toEqual([]);
  expect(picturesOf(requests[1]!.messages).map(({ data }) => data)).toEqual([Buffer.from(PNG).toString("base64")]);
  // The history names the copy; the bytes never enter it.
  expect(picturesOf(history)).toEqual([{ mime: "image/png", width: 37, height: 21, path: expect.stringContaining(handle.dir) }]);

  persistHistory(handle, history);
  rmSync(path.join(root, "shot.png"));
  const loaded = loadContext(root, handle.summary.id, dataDir);
  expect(picturesOf(loaded)).toEqual(picturesOf(history));
  const later = await turn(loaded, handle.dir, "and the colour?", [[...okReply]]);
  expect(picturesOf(later[0]!.messages).map(({ data }) => data)).toEqual([Buffer.from(PNG).toString("base64")]);
});

test("without a session folder the picture lives as long as the history does", async () => {
  const requests = await turn([], undefined, "look");
  expect(picturesOf(requests[1]!.messages)).toHaveLength(1);
});

test("a cleared result loses its picture, and the picture counts toward what clearing saves", async () => {
  const image = { mime: "image/png" as const, width: 1920, height: 1080, data: "QUJD" };
  const history: NormalizedMessage[] = Array.from({ length: 30 }, (_, at) => [
    { role: "assistant" as const, content: "", toolCalls: [{ id: `c${at}`, name: "read_file", arguments: "{}" }] },
    { role: "tool" as const, content: "Picture", toolCallId: `c${at}`, images: [image] },
  ]).flat();
  expect(planPrune(history, { collapseGroups: false }).savedTokens).toBeGreaterThan(20_000);
  const { pruned } = await pruneToolOutputs(history, { sessionDir: undefined, collapseGroups: false });
  expect(pruned).toBeGreaterThan(0);
  expect(picturesOf(history)).toHaveLength(30 - pruned);
});
