import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadAssistantConfig } from "./config";
import { setAssistantConfigValue } from "./config-write";
import { assistantConfigPath, ensureAssistantDir } from "./paths";
import { assistantSwitchOn, switchesFromEnv } from "./switches";
import { ASSISTANT_SWITCHES } from "./types";

let base: string;
let count = 0;
/** A fresh directory: the setting is read once per process and folder, so each one is a new start. */
const fresh = () => path.join(base, `start-${count++}`);

beforeEach(() => { base = mkdtempSync(path.join(tmpdir(), "keryx-switches-")); });
afterEach(() => rmSync(base, { recursive: true, force: true }));

test("with nothing saved every switch is on but capabilities, which sends the owner every command and edit", () => {
  const dir = fresh();
  expect(ASSISTANT_SWITCHES.filter((name) => !assistantSwitchOn(name, {}, dir))).toEqual(["capabilities"]);
});

test("the done card is on until it is turned off, by setting or environment", () => {
  expect(assistantSwitchOn("doneCard", {}, fresh())).toBe(true);
  expect(assistantSwitchOn("doneCard", { KERYX_ASSISTANT_DONE_CARD: "0" }, fresh())).toBe(false);
  const dir = fresh();
  expect(setAssistantConfigValue("switches.doneCard", "off", dir, "true").ok).toBe(true);
  expect(assistantSwitchOn("doneCard", {}, dir)).toBe(false);
});

test("the approval card is on until it is turned off, by setting or environment", () => {
  expect(assistantSwitchOn("approvalCard", {}, fresh())).toBe(true);
  expect(assistantSwitchOn("approvalCard", { KERYX_ASSISTANT_APPROVAL_CARD: "0" }, fresh())).toBe(false);
  const dir = fresh();
  expect(setAssistantConfigValue("switches.approvalCard", "off", dir, "true").ok).toBe(true);
  expect(assistantSwitchOn("approvalCard", {}, dir)).toBe(false);
});

test("a saved switch applies at the next start, not in the process that already read it", () => {
  const dir = fresh();
  expect(setAssistantConfigValue("switches.service", "off", dir).ok).toBe(true);
  expect(assistantSwitchOn("service", {}, dir)).toBe(false);
  expect(setAssistantConfigValue("switches.service", "on", dir, "false").ok).toBe(true);
  expect(loadAssistantConfig(dir)).toMatchObject({ ok: true, config: { switches: { addressBook: true, service: true } } });
  expect(assistantSwitchOn("service", {}, dir)).toBe(false);
});

test("the environment wins with 1 and 0; anything else leaves it to the setting", () => {
  const dir = fresh();
  setAssistantConfigValue("switches.addressBook", "false", dir);
  expect(assistantSwitchOn("addressBook", { KERYX_ASSISTANT_ADDRESS_BOOK: "1" }, dir)).toBe(true);
  expect(assistantSwitchOn("addressBook", { KERYX_ASSISTANT_ADDRESS_BOOK: "yes" }, dir)).toBe(false);
  expect(switchesFromEnv({ KERYX_ASSISTANT_ADDRESS_BOOK: "0", KERYX_ASSISTANT_SERVICE: " 1 ", KERYX_ASSISTANT_CAPABILITIES: "" })).toEqual({ addressBook: false, service: true });
});

test("an unusable config.json gives the defaults, and a bad value or name is refused", () => {
  const dir = fresh();
  ensureAssistantDir(dir);
  writeFileSync(assistantConfigPath(dir), "{");
  expect(assistantSwitchOn("addressBook", {}, dir)).toBe(true);
  const other = fresh();
  expect(setAssistantConfigValue("switches.service", "maybe", other)).toEqual({ ok: false, reason: "switches.service must be true or false" });
  expect(setAssistantConfigValue("switches.other", "on", other).ok).toBe(false);
});
