// The spend ledger on a real ACP connection (ADR-0006 S1): what a turn writes, for which session, and that a ledger that
// cannot be written changes nothing for the turn. The ledger itself is tested in `src/assistant/spend.test.ts`.

import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setModelCapabilityField } from "../harness/routing/model-profile";
import { localDay, spendDirPath } from "../assistant/spend-ledger";
import { readSpend } from "../assistant/spend";
import { driveTurn, removeFixtureFiles, shellHarness, textRound, toolRound, type Round, type ShellHarness, type ShellHarnessOptions } from "./shell-profile.test-helpers";

const open: ShellHarness[] = [];
const flagBefore = process.env["KERYX_SPEND_LEDGER"];
afterEach(async () => {
  for (const h of open.splice(0)) {
    await h.end();
    rmSync(h.projectDir, { recursive: true, force: true });
  }
  removeFixtureFiles();
  if (flagBefore === undefined) delete process.env["KERYX_SPEND_LEDGER"];
  else process.env["KERYX_SPEND_LEDGER"] = flagBefore;
});

async function connect(rounds: readonly Round[], serverOptions: ShellHarnessOptions["serverOptions"] = {}, flag = "1"): Promise<{ h: ShellHarness; sessionId: string }> {
  process.env["KERYX_SPEND_LEDGER"] = flag;
  const h = shellHarness({ rounds, serverOptions });
  open.push(h);
  await h.initialize();
  return { h, sessionId: (await h.newSession()).sessionId };
}

const dataDir = (h: ShellHarness): string => path.join(h.projectDir, "data");
function ledgerText(h: ShellHarness): string {
  const dir = spendDirPath(dataDir(h));
  return readdirSync(dir).map((name) => readFileSync(path.join(dir, name), "utf8")).join("");
}
const ledger = (h: ShellHarness): Record<string, unknown>[] => ledgerText(h).trimEnd().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);

const TWO_CALLS = [toolRound("c1", "update_plan", { note: "SECRET-TOOL-INPUT" }, { inputTokens: 100, outputTokens: 10 }), textRound("SECRET-REPLY", { inputTokens: 200, outputTokens: 20 })];

test("a turn with two model calls writes two lines with the session, project, model, tokens and cost, and none of the text", async () => {
  const { h, sessionId } = await connect(TWO_CALLS);
  const { reply } = await driveTurn(h, sessionId, "SECRET-PROMPT");
  expect(reply.result).toMatchObject({ stopReason: "end_turn" });
  const lines = ledger(h);
  expect(lines).toHaveLength(2);
  const same = { v: 1, day: localDay(new Date()), sessionId, projectRoot: h.projectDir, surface: "acp", provider: "test", model: "test-model", costUsd: null, costBasis: "unknown" };
  expect(lines[0]).toMatchObject({ ...same, tokens: { in: 100, out: 10, cacheRead: 0, cacheWrite: 0 } });
  expect(lines[1]).toMatchObject({ ...same, tokens: { in: 200, out: 20, cacheRead: 0, cacheWrite: 0 } });
  // Both are of one turn.
  expect(typeof lines[0]?.["turnId"]).toBe("string");
  expect(lines[1]?.["turnId"]).toBe(lines[0]?.["turnId"]);
  expect(ledgerText(h)).not.toContain("SECRET");
});

test("a call on a priced model carries its cost, and the report adds it up", async () => {
  const configDir = mkdtempSync(path.join(tmpdir(), "keryx-spend-prices-"));
  try {
    await setModelCapabilityField("openai", "priced", { path: "price.input", value: 4 }, configDir);
    await setModelCapabilityField("openai", "priced", { path: "price.output", value: 10 }, configDir);
    const { h, sessionId } = await connect([textRound("ok", { inputTokens: 1_000_000, outputTokens: 200_000 })], { providerId: "openai", modelId: "priced", shellConfigDir: configDir });
    await driveTurn(h, sessionId, "go");
    expect(ledger(h)).toMatchObject([{ costUsd: 6, costBasis: "profile-estimate" }]);
    const report = await readSpend({ since: new Date(Date.now() - 60_000), until: new Date(Date.now() + 1000) }, { dir: configDir, dataDir: dataDir(h) });
    expect(report.sessions).toMatchObject([{ sessionId, projectRoot: h.projectDir, group: "own", usd: 6 }]);
  } finally {
    rmSync(configDir, { recursive: true, force: true });
  }
});

test("a native subagent's calls are lines of the session that started it", async () => {
  const usage = { inputTokens: 7, outputTokens: 3 };
  const { h, sessionId } = await connect(
    [toolRound("s1", "spawn_subagent", { task: "look around", label: "scout" }, usage), textRound("the child found 42", { inputTokens: 50, outputTokens: 5 }), textRound("parent done", usage)],
    { providerId: "ollama", modelId: "fixture" },
  );
  await driveTurn(h, sessionId, "delegate it");
  const child = ledger(h).filter((line) => line["surface"] === "child");
  expect(child).toMatchObject([{ sessionId, projectRoot: h.projectDir, parentSurface: "acp", provider: "ollama", model: "fixture", tokens: { in: 50, out: 5 } }]);
  expect(ledger(h).filter((line) => line["surface"] === "acp")).toHaveLength(2);
});

test("a side question is a line of its session, outside any turn", async () => {
  const { h, sessionId } = await connect([textRound("Side reply", { inputTokens: 30, outputTokens: 4 })]);
  const id = h.request("_keryx/side_question", { sessionId, question: "How is it going?" });
  expect((await h.waitFor((f) => f.id === id)).result).toEqual({ answer: "Side reply" });
  const lines = ledger(h);
  expect(lines).toMatchObject([{ sessionId, projectRoot: h.projectDir, surface: "acp", tokens: { in: 30, out: 4 } }]);
  expect(lines[0]).not.toHaveProperty("turnId");
});

test("a ledger that cannot be written leaves the turn as it was, and is logged once", async () => {
  const { h, sessionId } = await connect(TWO_CALLS);
  mkdirSync(path.join(spendDirPath(dataDir(h)), `${localDay(new Date())}.jsonl`), { recursive: true });
  const { reply } = await driveTurn(h, sessionId, "go");
  expect(reply.result).toMatchObject({ stopReason: "end_turn" });
  expect(JSON.stringify(h.frames)).toContain("SECRET-REPLY");
  expect(h.stderr.filter((line) => line.includes("spend ledger"))).toHaveLength(1);
});

test("with the flag off a turn writes no ledger", async () => {
  const { h, sessionId } = await connect(TWO_CALLS, {}, "0");
  await driveTurn(h, sessionId, "go");
  expect(existsSync(spendDirPath(dataDir(h)))).toBe(false);
});
