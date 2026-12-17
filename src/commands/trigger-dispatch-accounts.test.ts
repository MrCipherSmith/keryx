// Flow 542 fix round 5, lane D2: trigger dispatch and further accounts. An account id is
// resolved in the config dir the dispatch is given, for the usage rule, the draft-time
// credential check and the schedule provider alike (TST-R4-W5-F-002, ARC-R4-W6-F-001).
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { addProviderAccount } from "../lib/provider-accounts";
import { makeScheduleProvider, providerHasUsableCredential, providerReportsUsage } from "./trigger-dispatch";

const REAL_XDG = process.env.XDG_DATA_HOME;
const KEY_VARS = ["DEEPSEEK_API_KEY", "ANTHROPIC_API_KEY"] as const;
const savedKeys = new Map<string, string | undefined>();
let ROOT = "";

beforeEach(async () => {
  ROOT = await mkdtemp(path.join(tmpdir(), "gd-trigger-dispatch-accounts-"));
  process.env.XDG_DATA_HOME = path.join(ROOT, "xdg");
  for (const name of KEY_VARS) {
    savedKeys.set(name, process.env[name]);
    delete process.env[name];
  }
});

afterEach(async () => {
  if (REAL_XDG === undefined) delete process.env.XDG_DATA_HOME;
  else process.env.XDG_DATA_HOME = REAL_XDG;
  for (const name of KEY_VARS) {
    const saved = savedKeys.get(name);
    if (saved === undefined) delete process.env[name];
    else process.env[name] = saved;
  }
  await rm(ROOT, { recursive: true, force: true });
});

test("providerReportsUsage decides an account by its type, in the config dir it is given (TST-R4-W5-F-002)", () => {
  const dir = path.join(ROOT, "config");
  const anthropic = addProviderAccount("anthropic", { apiKey: "test-only-anthropic-2" }, dir);
  const codex = addProviderAccount("openai-codex", {}, dir);
  const gemini = addProviderAccount("gemini", { apiKey: "test-only-gemini-2" }, dir);

  expect(providerReportsUsage(anthropic, dir)).toBe(true);
  expect(providerReportsUsage(codex, dir)).toBe(false);
  expect(providerReportsUsage(gemini, dir)).toBe(true);
  // The account is unknown to the user's own (empty) config dir.
  expect(providerReportsUsage(anthropic)).toBe(false);
});

test("the draft-time credential check and the schedule provider read an account's key in the given config dir (ARC-R4-W6-F-001)", () => {
  const dir = path.join(ROOT, "config");
  const account = addProviderAccount("deepseek", { apiKey: "test-only-deepseek-2" }, dir);
  const dispatch = { provider: account, model: "deepseek-chat" } as Parameters<typeof makeScheduleProvider>[0];

  expect(providerHasUsableCredential(dispatch, dir)).toEqual({ ok: true });
  expect(providerHasUsableCredential(dispatch).ok).toBe(false);

  expect("error" in makeScheduleProvider(dispatch, dir)).toBe(false);
  expect("error" in makeScheduleProvider(dispatch)).toBe(true);
});
