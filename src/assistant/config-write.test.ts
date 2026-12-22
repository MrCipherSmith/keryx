// The writer of the assistant's `config.json` (flow 541 T9; follow-ups of flow 542, task T5).
//
// Pinned here: who may import the writer (review r1 F-055), that a load failure says which kind it is (r1 F-057),
// and that the chat model is never written half a pair by `config set` (r2 F-014, F-032).

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadAssistantConfig } from "./config";
import { saveAssistantTelegramConfig, setAssistantChatModel, setAssistantConfigValue } from "./config-write";
import { assistantConfigPath, ensureAssistantDir } from "./paths";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "keryx-assistant-config-write-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function putConfig(doc: unknown): string {
  ensureAssistantDir(dir);
  const text = `${JSON.stringify(doc, null, 2)}\n`;
  writeFileSync(assistantConfigPath(dir), text, { mode: 0o600 });
  return text;
}

describe("F-055: who imports the config writer", () => {
  // A plain walk, like rights-write.test.ts: every loading position, with or without an extension.
  const LOADS_WRITER = /(?:\bfrom\s*|\bimport\s*\(?\s*|\brequire\s*\(\s*)["'`][^"'`]*\bconfig-write(?:\.[cm]?[jt]s)?["'`]/;

  test("the pattern sees every loading spelling", () => {
    for (const line of ['import { a } from "./config-write";', "export * from '../assistant/config-write.ts';", 'await import("./config-write.js")', 'require("./config-write")']) {
      expect({ line, loads: LOADS_WRITER.test(line) }).toEqual({ line, loads: true });
    }
    expect(LOADS_WRITER.test('import { parseAssistantConfig } from "./config";')).toBe(false);
  });

  test("only the operator's commands and the chat's model switch load the writer; the daemon graph does not", () => {
    const root = path.join(import.meta.dir, "..");
    const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter(
      (file) => /\.[cm]?[jt]sx?$/.test(file) && !file.includes(".test.") && !file.includes("node_modules"),
    );
    expect(files.length).toBeGreaterThan(200);
    const importers = files
      .filter((file) => !file.endsWith("assistant/config-write.ts"))
      .filter((file) => LOADS_WRITER.test(readFileSync(path.join(root, file), "utf8")))
      .map((file) => file.split(path.sep).join("/"))
      .sort();
    expect(importers).toEqual(["commands/acp.ts", "commands/assistant.ts"]);
  });
});

describe("F-057: a load failure says which kind it is", () => {
  test("a config.json that cannot be read is `unreadable`, content it refuses is `invalid`", () => {
    ensureAssistantDir(dir);
    mkdirSync(assistantConfigPath(dir));
    expect(loadAssistantConfig(dir)).toMatchObject({ ok: false, kind: "unreadable" });
    rmSync(assistantConfigPath(dir), { recursive: true });

    putConfig({ deadlineSeconds: "soon" });
    expect(loadAssistantConfig(dir)).toMatchObject({ ok: false, kind: "invalid" });
    writeFileSync(assistantConfigPath(dir), "{ not json", { mode: 0o600 });
    expect(loadAssistantConfig(dir)).toMatchObject({ ok: false, kind: "invalid" });
  });

  test("a write over a config.json that cannot be read reports the failure and writes nothing", () => {
    ensureAssistantDir(dir);
    mkdirSync(assistantConfigPath(dir));
    const result = setAssistantConfigValue("deadlineSeconds", "60", dir);
    expect(result).toMatchObject({ ok: false });
    expect(result.ok ? "" : result.reason).toContain("cannot be read");
  });
});

describe("F-014, F-032: the chat model is one pair, never written half by `config set`", () => {
  test.each(["chat.provider", "chat.model"])("config set %s is refused with a hint to set-chat-model, and the file stays", (key) => {
    const before = putConfig({ deadlineSeconds: 90, chat: { provider: "anthropic", model: "opus" } });
    for (const value of ["ollama", ""]) {
      const result = setAssistantConfigValue(key, value, dir);
      expect(result.ok).toBe(false);
      const reason = result.ok ? "" : result.reason;
      expect(reason).toContain(key);
      expect(reason).toContain("set-chat-model");
      expect(readFileSync(assistantConfigPath(dir), "utf8")).toBe(before);
    }
  });

  test("a refusal creates no file", () => {
    expect(setAssistantConfigValue("chat.provider", "ollama", dir).ok).toBe(false);
    expect(existsSync(assistantConfigPath(dir))).toBe(false);
  });

  test("set-chat-model still writes both keys of the pair in one edit", () => {
    putConfig({ deadlineSeconds: 90 });
    expect(setAssistantChatModel({ provider: "ollama", model: "qwen" }, dir)).toMatchObject({ ok: true });
    expect(loadAssistantConfig(dir)).toMatchObject({ ok: true, config: { chat: { provider: "ollama", model: "qwen" }, deadlineSeconds: 90 } });
  });

  test("the other settable keys are unchanged", () => {
    putConfig({});
    expect(setAssistantConfigValue("deadlineSeconds", "60", dir)).toMatchObject({ ok: true });
    expect(setAssistantConfigValue("telegram.topicName", "Ops", dir)).toMatchObject({ ok: true });
    expect(setAssistantConfigValue("tiers.triage", "standard", dir)).toMatchObject({ ok: true });
  });
});

describe("the daily digest's settings", () => {
  test("digest.time takes HH:MM and digest.enabled on or off; anything else is refused and the file stays", () => {
    expect(loadAssistantConfig(dir)).toMatchObject({ ok: true, config: { digest: { enabled: true, time: "09:00" } } });
    expect(setAssistantConfigValue("digest.time", "18:45", dir)).toMatchObject({ ok: true });
    expect(setAssistantConfigValue("digest.enabled", "off", dir)).toMatchObject({ ok: true });
    expect(loadAssistantConfig(dir)).toMatchObject({ ok: true, config: { digest: { enabled: false, time: "18:45" } } });
    const before = readFileSync(assistantConfigPath(dir), "utf8");
    for (const time of ["9:00", "24:00", "09:60", "09:00:00", "morning", ""]) expect(setAssistantConfigValue("digest.time", time, dir)).toMatchObject({ ok: false });
    expect(setAssistantConfigValue("digest.enabled", "maybe", dir)).toMatchObject({ ok: false });
    expect(readFileSync(assistantConfigPath(dir), "utf8")).toBe(before);
    putConfig({ digest: { time: "09:00", zone: "UTC" } });
    expect(loadAssistantConfig(dir)).toMatchObject({ ok: false, kind: "invalid" });
  });
});

describe("the Telegram block writer", () => {
  test("saveAssistantTelegramConfig lives beside the other config writers and keeps the file's other keys", () => {
    putConfig({ deadlineSeconds: 45 });
    expect(saveAssistantTelegramConfig({ chatId: -100, allowedUserIds: [1, 1, 2], topicName: "Ops" }, dir)).toEqual({ ok: true });
    expect(loadAssistantConfig(dir)).toMatchObject({ ok: true, config: { deadlineSeconds: 45, telegram: { chatId: -100, allowedUserIds: [1, 2], topicName: "Ops" } } });
  });

  test("a precondition that finds the file moved refuses as stale and writes nothing", () => {
    const before = putConfig({ deadlineSeconds: 45 });
    const result = saveAssistantTelegramConfig({ chatId: -100, allowedUserIds: [1] }, dir, () => "it changed");
    expect(result).toEqual({ ok: false, reason: "it changed", stale: true });
    expect(readFileSync(assistantConfigPath(dir), "utf8")).toBe(before);
  });
});

// Review r1 F-065, flow 542 review (highload F-002, logic F-001 of slice 12): the config lock waited 5 s while a crashed
// writer's lock became breakable only after the default 10 s, so every config write, the assistant chat's model switch
// included, failed for that window. A crashed writer is recognised by its pid; a live writer's lock is never broken early.
describe("F-065: the config lock and a writer that died holding it", () => {
  const FILE_LOCK = path.join(import.meta.dir, "../lib/file-lock.ts");

  test("a lock left by a writer killed inside its section does not hold the chat's model switch", () => {
    putConfig({ deadlineSeconds: 90 });
    const lock = `${assistantConfigPath(dir)}.lock`;
    const killed = Bun.spawnSync([
      process.execPath,
      "-e",
      `const { withFileLock } = await import(${JSON.stringify(FILE_LOCK)}); withFileLock(${JSON.stringify(lock)}, () => process.kill(process.pid, "SIGKILL"));`,
    ]);
    expect(killed.signalCode).toBe("SIGKILL");
    expect(existsSync(lock)).toBe(true);
    const started = Date.now();
    expect(setAssistantChatModel({ provider: "ollama", model: "qwen" }, dir)).toMatchObject({ ok: true });
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(loadAssistantConfig(dir)).toMatchObject({ ok: true, config: { chat: { provider: "ollama", model: "qwen" } } });
  }, 20_000);

  test("a live writer's lock is waited on, never broken, and the write lands after it", async () => {
    putConfig({ deadlineSeconds: 90 });
    const lock = `${assistantConfigPath(dir)}.lock`;
    const ready = path.join(dir, "holder-ready");
    const holder = Bun.spawn(
      [
        process.execPath,
        "-e",
        `const { readFileSync, writeFileSync } = await import("node:fs");
         const { withFileLock } = await import(${JSON.stringify(FILE_LOCK)});
         const lock = ${JSON.stringify(lock)};
         const outcome = withFileLock(lock, () => {
           const mine = readFileSync(lock, "utf8");
           writeFileSync(${JSON.stringify(ready)}, "held");
           Bun.sleepSync(3_600);
           try { return readFileSync(lock, "utf8") === mine ? "intact" : "broken"; } catch { return "broken"; }
         });
         process.stdout.write(String(outcome));`,
      ],
      { stdout: "pipe" },
    );
    const until = Date.now() + 10_000;
    while (!existsSync(ready)) {
      if (Date.now() > until) throw new Error("the slow holder never took the lock");
      await Bun.sleep(5);
    }
    expect(setAssistantConfigValue("deadlineSeconds", "60", dir)).toMatchObject({ ok: true });
    expect(await holder.exited).toBe(0);
    expect(await new Response(holder.stdout).text()).toBe("intact");
  }, 20_000);
});
