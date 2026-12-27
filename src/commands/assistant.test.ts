// `keryx assistant` (flow 540, task T8): the verbs, the JSON shapes both surfaces render, the revoke
// path, the usage errors, and the promise that no token is ever printed.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { submitRequest } from "../assistant/broker";
import { buildPendingView, buildStatusView, type AssistantStatusView, type PendingView } from "../assistant/display";
import { journalOperatorAnswer, listDecisions } from "../assistant/journal";
import { loadAssistantConfig } from "../assistant/config";
import { newPreferenceId, savePreference } from "../assistant/preferences";
import { pauseErrand, readErrands } from "../assistant/errands";
import { assistantBotTokenPath, assistantConfigPath, ensureAssistantDir } from "../assistant/paths";
import type { RunAssistantOptions, RunAssistantResult } from "../assistant/process";
import type { AssistantRequest } from "../assistant/types";
import { projectIdentity, projectRegistryPath, registerProject } from "../lib/project-registry";
import { fileShellAuditStore, ShellAuditJournal, type ShellAuditApproval } from "../assistant/shell-audit";
import { readSpend, spendWords, type SpendReport } from "../assistant/spend";
import { localDay, recordSpend, SPEND_KEEP_DAYS, spendDirPath, type SpendCall } from "../assistant/spend-ledger";
import { addressBookPath, storeDesktopProjects } from "../assistant/address-book";
import { digestStatePath } from "../assistant/digest-clock";
import { FakeBotApi } from "../remote/fake-bot-api";
import { assistantCommand } from "./assistant";

let dir: string;
let out: string[];
let err: string[];
const realLog = console.log;
const realError = console.error;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "keryx-assistant-cli-"));
  out = [];
  err = [];
  console.log = (...parts: unknown[]): void => {
    out.push(parts.map(String).join(" "));
  };
  console.error = (...parts: unknown[]): void => {
    err.push(parts.map(String).join(" "));
  };
});

afterEach(() => {
  console.log = realLog;
  console.error = realError;
  rmSync(dir, { recursive: true, force: true });
  process.exitCode = 0;
});

// Built from two halves so no scanner mistakes the fixture for a credential.
const FAKE_TOKEN = `1234567890:${"FAKE_TEST_VALUE_".repeat(2)}abcdef`;

function request(id: string, over: Partial<AssistantRequest> = {}): AssistantRequest {
  return {
    id,
    sessionId: "s1",
    project: "/work/demo",
    class: "read-only-tool",
    kind: "permission",
    tool: "read_file",
    args: { path: "src/a.ts" },
    reason: "read a source file",
    raisedAt: "2026-12-14T10:00:00.000Z",
    sessionStateRef: "t1",
    ...over,
  };
}

function printed(): string {
  return out.join("\n");
}

const STATUS_KEYS = ["chatId", "chatService", "createdSessions", "pending", "pid", "projects", "running", "sessions", "sourcesCovered", "telegram", "tokenSet"];
// The request itself travels too (owner decision 2026-12-18): Desktop's Status panel shows and answers it.
const PENDING_KEYS = ["class", "detail", "id", "kind", "project", "raisedAt", "requestKind", "sessionId", "status", "summary", "tool", "verbs"];

describe("help and usage errors", () => {
  test("no argument prints the help, names every verb and offers no reset-breaker", async () => {
    await assistantCommand([]);
    const text = printed();
    for (const verb of [
      "start",
      "stop",
      "status",
      "pending",
      "revoke",
      "audit",
      "spend",
      "autostart",
      "capabilities",
      "telegram set-token",
      "telegram set-chat",
      "telegram set-users",
      "telegram set-topic",
      "config set",
      "config set-chat-model",
      "config show",
      "rights show",
      "rights set",
    ]) {
      expect(text).toContain(`keryx assistant ${verb}`);
    }
    expect(text).not.toContain("reset-breaker");
    // The settable keys are named in the help, the chat's own provider and model included (F-064).
    expect(text).toContain("chat.provider");
    expect(text).toContain("chat.model");
    expect(process.exitCode ?? 0).toBe(0);
  });

  test("an unknown subcommand exits 1 and says so on stderr", async () => {
    await assistantCommand(["frobnicate"]);
    expect(err.join("\n")).toContain("Unknown assistant subcommand: frobnicate");
    expect(process.exitCode).toBe(1);
  });

  test("an unknown flag is refused with the accepted list", async () => {
    await expect(assistantCommand(["status", "--bogus"])).rejects.toThrow("Unknown option for `keryx assistant status`: --bogus");
    await expect(assistantCommand(["pending", "--bogus"])).rejects.toThrow("--bogus");
  });

  test("reset-breaker is not a verb in this flow", async () => {
    await assistantCommand(["reset-breaker"]);
    expect(process.exitCode).toBe(1);
  });
});

describe("capabilities", () => {
  test("prints every capability, the chat's tools, its cards, the keryx verbs and the request classes", async () => {
    await assistantCommand(["capabilities"]);
    const text = printed();
    for (const part of ["read", "change-with-card", "never", "project_request_answer", "review_publish", "project_gdgraph_build", "keryx wiki ask", "project-shell", "switches.capabilities"]) {
      expect(text).toContain(part);
    }
    expect(process.exitCode ?? 0).toBe(0);
  });

  test("--json prints the rows and whether approval by capability is on", async () => {
    await assistantCommand(["capabilities", "--json"]);
    const parsed = JSON.parse(printed()) as { approvalByCapability: boolean; capabilities: { kind: string; name: string; capability: string }[] };
    expect(typeof parsed.approvalByCapability).toBe("boolean");
    expect(new Set(parsed.capabilities.map((row) => row.kind))).toEqual(new Set(["chat-tool", "operator-card", "keryx-verb", "request-class"]));
    expect(parsed.capabilities.find((row) => row.name === "project-shell")?.capability).toBe("change-with-card");
  });

  test("an unknown flag is refused", async () => {
    await expect(assistantCommand(["capabilities", "--bogus"])).rejects.toThrow("--bogus");
  });
});

describe("status", () => {
  test("--json prints exactly the AssistantStatusView keys and equals the builder", async () => {
    submitRequest(request("r1"), dir);
    await assistantCommand(["status", "--json", "--dir", dir]);
    const view = JSON.parse(printed()) as AssistantStatusView;
    expect(Object.keys(view).sort()).toEqual(STATUS_KEYS);
    expect(view.running).toBe(false);
    expect(view.pid).toBeNull();
    expect(view.telegram).toBe("not-configured");
    expect(view.tokenSet).toBe(false);
    expect(view.chatId).toBeNull();
    expect(Array.isArray(view.sourcesCovered)).toBe(true);
    expect(Array.isArray(view.sessions)).toBe(true);
    expect(view.pending.map((row) => row.id)).toEqual(["r1"]);
    expect(Object.keys(view.pending[0] as PendingView).sort()).toEqual(PENDING_KEYS);
    const direct = await buildStatusView(dir);
    expect(view).toEqual(JSON.parse(JSON.stringify(direct)) as AssistantStatusView);
  });

  test("plain text names the process state, Telegram and the pending count", async () => {
    submitRequest(request("r1"), dir);
    await assistantCommand(["status", "--dir", dir]);
    expect(printed()).toContain("Assistant: not running");
    expect(printed()).toContain("Telegram: not-configured");
    expect(printed()).toContain("Telegram chat: (not set)");
    expect(printed()).toContain("Pending requests: 1");
    expect(printed()).toContain("r1");
  });

  // Review r1 F-017 (operator: uphold AC15 as written): status reports the saved Telegram chat id, from the
  // moment it is saved, token or no token. The token itself never travels; tokenSet stays a yes or no.
  test("--json and plain text report the saved chat id, before and after the token is set", async () => {
    await assistantCommand(["telegram", "set-chat", "-1003908750902", "4242,4343", "--dir", dir]);
    out.length = 0;
    await assistantCommand(["status", "--json", "--dir", dir]);
    let view = JSON.parse(printed()) as AssistantStatusView;
    expect(view.chatId).toBe(-1003908750902);
    expect(view.telegram).toBe("not-configured");
    expect(view.tokenSet).toBe(false);

    await assistantCommand(["telegram", "set-token", "--dir", dir], { readSecret: async () => FAKE_TOKEN });
    out.length = 0;
    await assistantCommand(["status", "--json", "--dir", dir]);
    view = JSON.parse(printed()) as AssistantStatusView;
    expect(view.chatId).toBe(-1003908750902);
    expect(view.telegram).toBe("configured");
    expect(view.tokenSet).toBe(true);
    expect(printed()).not.toContain(FAKE_TOKEN);
    expect(printed()).not.toContain("4343");

    out.length = 0;
    await assistantCommand(["status", "--dir", dir]);
    expect(printed()).toContain("Telegram chat: -1003908750902");
    expect(printed()).not.toContain(FAKE_TOKEN);
  });

  test("an unreadable config.json reports no chat id rather than failing", async () => {
    ensureAssistantDir(dir);
    writeFileSync(assistantConfigPath(dir), "{ not json\n", { mode: 0o600 });
    await assistantCommand(["status", "--json", "--dir", dir]);
    expect((JSON.parse(printed()) as AssistantStatusView).chatId).toBeNull();
  });

  // Review 2026-12-16 security-code-w3 F-001 / degradation-w2 DEG-W2-002: Settings picks rights overrides from the
  // projects keryx knows, and rights.ts matches an override by the exact project key. `projects` carries the registered
  // paths raw, never through the display redaction and clip that `sessions[].project` goes through.
  test("--json lists the registered projects raw, even a path the display view would mask or clip", async () => {
    const root = path.join(dir, "GoogleDrive-someone@example.com", "p".repeat(220));
    mkdirSync(path.join(root, ".metaproject"), { recursive: true });
    expect(registerProject(root, { dir }).ok).toBe(true);
    await assistantCommand(["status", "--json", "--dir", dir]);
    const view = JSON.parse(printed()) as AssistantStatusView;
    const key = projectIdentity(root);
    expect(key.length).toBeGreaterThan(200);
    expect(view.projects).toEqual([key]);
  });

  test("--json reports projects as null when the project registry cannot be read, so no project is called unknown", async () => {
    mkdirSync(path.dirname(projectRegistryPath(dir)), { recursive: true });
    writeFileSync(projectRegistryPath(dir), "{ not json\n");
    await assistantCommand(["status", "--json", "--dir", dir]);
    expect((JSON.parse(printed()) as AssistantStatusView).projects).toBeNull();
  });
});

describe("pending", () => {
  test("--json prints the PendingView array, oldest first, with what each asks and how it may be answered", async () => {
    submitRequest(request("r2", { raisedAt: "2026-12-14T10:05:00.000Z" }), dir);
    submitRequest(request("r1"), dir);
    await assistantCommand(["pending", "--json", "--dir", dir]);
    const rows = JSON.parse(printed()) as PendingView[];
    expect(rows.map((row) => row.id)).toEqual(["r1", "r2"]);
    expect(rows.every((row) => Object.keys(row).sort().join() === PENDING_KEYS.join())).toBe(true);
    expect(rows.every((row) => row.status === "pending")).toBe(true);
    expect(rows[0]).toMatchObject({ requestKind: "permission", summary: "src/a.ts", verbs: ["allow", "deny"] });
    expect(rows).toEqual(JSON.parse(JSON.stringify(buildPendingView(dir))) as PendingView[]);
  });

  test("--session keeps the rows of one session; a missing value is a usage error", async () => {
    submitRequest(request("r1", { sessionId: "s1" }), dir);
    submitRequest(request("r2", { sessionId: "s2", raisedAt: "2026-12-14T10:05:00.000Z" }), dir);
    await assistantCommand(["pending", "--session", "s2", "--json", "--dir", dir]);
    expect((JSON.parse(printed()) as PendingView[]).map((row) => row.id)).toEqual(["r2"]);
    out.length = 0;
    await assistantCommand(["pending", "--session", "--json", "--dir", dir]);
    expect(err.join("\n")).toContain("Usage: keryx assistant pending");
    expect(process.exitCode).toBe(1);
  });

  test("an empty list says so, and --json prints an empty array", async () => {
    await assistantCommand(["pending", "--dir", dir]);
    expect(printed()).toBe("No pending requests.");
    out.length = 0;
    await assistantCommand(["pending", "--json", "--dir", dir]);
    expect(JSON.parse(printed())).toEqual([]);
  });

  test("free text is clipped to 200 characters", async () => {
    submitRequest(request("r1", { tool: "t".repeat(500) }), dir);
    const rows = buildPendingView(dir);
    expect(rows[0]?.tool.length).toBeLessThanOrEqual(200);
  });
});

describe("revoke", () => {
  function answer(id: string): void {
    journalOperatorAnswer(
      {
        request: { id, sessionId: "s1", project: "/work/demo", class: "read-only-tool" },
        ruleMatched: null,
        rightsVersion: 1,
        model: null,
        answer: { decision: "allow" },
        press: { via: "telegram", fromId: 4242, chatId: -100123 },
      },
      dir,
    );
  }

  test("marks an answered request revoked and says nothing was undone", async () => {
    answer("r1");
    await assistantCommand(["revoke", "r1", "--reason", "wrong file", "--dir", dir]);
    expect(printed()).toContain("Marked the answer to r1 as revoked");
    expect(process.exitCode ?? 0).toBe(0);
    expect(listDecisions(dir)).toMatchObject([{ requestId: "r1", revoked: true, revokeReason: "wrong file" }]);
  });

  test("a second revoke is refused", async () => {
    answer("r1");
    await assistantCommand(["revoke", "r1", "--reason", "wrong file", "--dir", dir]);
    out.length = 0;
    await assistantCommand(["revoke", "r1", "--reason", "again", "--dir", dir]);
    expect(err.join("\n")).toContain("already revoked");
    expect(process.exitCode).toBe(1);
  });

  test("an unknown request id is refused", async () => {
    await assistantCommand(["revoke", "nope", "--reason", "x", "--dir", dir]);
    expect(err.join("\n")).toContain("No decision is recorded");
    expect(process.exitCode).toBe(1);
  });

  test("a reason is required and so is an id", async () => {
    await assistantCommand(["revoke", "r1", "--dir", dir]);
    expect(err.join("\n")).toContain("A reason is required");
    expect(process.exitCode).toBe(1);
    err.length = 0;
    await assistantCommand(["revoke", "--reason", "x", "--dir", dir]);
    expect(err.join("\n")).toContain("Usage: keryx assistant revoke");
    err.length = 0;
    await assistantCommand(["revoke", "r1", "--reason", "   ", "--dir", dir]);
    expect(err.join("\n")).toContain("A reason is required");
  });
});

describe("answer", () => {
  const FROM_DESKTOP = { isTerminal: false, env: { KERYX_ASSISTANT_ANSWER_FROM: "desktop" } };

  test("without a terminal or Keryx Desktop's marker it refuses and writes nothing (an agent's shell has neither)", async () => {
    submitRequest(request("r1", { askerPid: process.pid }), dir);
    await assistantCommand(["answer", "r1", "allow", "--json", "--dir", dir], { isTerminal: false, env: {} });
    expect(process.exitCode).toBe(1);
    expect(JSON.parse(printed())).toMatchObject({ ok: false, reason: expect.stringContaining("only at a terminal or from Keryx Desktop") });
    expect(listDecisions(dir)).toEqual([]);
    out.length = 0;
    process.exitCode = 0;
    await assistantCommand(["answer", "r1", "allow", "--json", "--dir", dir], { isTerminal: true, env: {} });
    expect(JSON.parse(printed())).toEqual({ ok: true });
  });

  const live = { askerPid: process.pid };
  const ask = (id: string): AssistantRequest =>
    request(id, {
      ...live,
      class: "question-clarify",
      kind: "ask",
      tool: "_keryx/ask_user",
      args: { question: "Which?", options: [{ id: "a", label: "A", description: "", recommended: false }, { id: "b", label: "B", description: "", recommended: true }], allowFreeform: false },
    });

  test("allow answers a pending permission as the operator, from Keryx Desktop", async () => {
    submitRequest(request("r1", live), dir);
    await assistantCommand(["answer", "r1", "allow", "--json", "--dir", dir], FROM_DESKTOP);
    expect(JSON.parse(printed())).toEqual({ ok: true });
    expect(process.exitCode ?? 0).toBe(0);
    expect(listDecisions(dir)).toMatchObject([{ requestId: "r1", decidedBy: "operator", via: "desktop", answer: { decision: "allow" } }]);
  });

  test("answer reads its text from stdin and names an option", async () => {
    submitRequest(ask("q1"), dir);
    await assistantCommand(["answer", "q1", "answer", "--dir", dir], { ...FROM_DESKTOP, readInput: async () => "A\n" });
    expect(printed()).toContain("Answered q1");
    expect(listDecisions(dir)).toMatchObject([{ requestId: "q1", answer: { decision: "other", text: "a" } }]);
  });

  test("option names a question's option by id, label or number, and says which it chose", async () => {
    submitRequest(ask("q1"), dir);
    await assistantCommand(["answer", "q1", "option", "2", "--json", "--dir", dir], FROM_DESKTOP);
    expect(JSON.parse(printed())).toEqual({ ok: true, option: { id: "b", label: "B" } });
    expect(listDecisions(dir)).toMatchObject([{ requestId: "q1", decidedBy: "operator", via: "desktop", answer: { decision: "other", text: "b" } }]);
  });

  test("option is strict, gated like every answer, and needs exactly one word", async () => {
    submitRequest(ask("q1"), dir);
    await assistantCommand(["answer", "q1", "option", "c", "--dir", dir], FROM_DESKTOP);
    expect(err.join("\n")).toContain("The answer was not recorded");
    err.length = 0;
    await assistantCommand(["answer", "q1", "option", "--dir", dir], FROM_DESKTOP);
    expect(err.join("\n")).toContain("Usage: keryx assistant answer");
    err.length = 0;
    await assistantCommand(["answer", "q1", "option", "a", "--json", "--dir", dir], { isTerminal: false, env: {} });
    expect(JSON.parse(printed())).toMatchObject({ ok: false, reason: expect.stringContaining("only at a terminal or from Keryx Desktop") });
    expect(listDecisions(dir)).toEqual([]);
  });

  test("a refusal exits 1 with its reason and writes nothing", async () => {
    submitRequest(ask("q1"), dir);
    await assistantCommand(["answer", "q1", "allow", "--dir", dir], FROM_DESKTOP);
    expect(process.exitCode).toBe(1);
    expect(err.join("\n")).toContain("not offered");
    err.length = 0;
    await assistantCommand(["answer", "q1", "answer", "--dir", dir], { ...FROM_DESKTOP, readInput: async () => "   " });
    expect(err.join("\n")).toContain("empty");
    err.length = 0;
    await assistantCommand(["answer", "q1", "maybe", "--dir", dir], FROM_DESKTOP);
    expect(err.join("\n")).toContain("Usage: keryx assistant answer");
    expect(listDecisions(dir)).toEqual([]);
  });
});

describe("telegram", () => {
  test("set-token stores the token owner-only and never prints it", async () => {
    await assistantCommand(["telegram", "set-token", "--dir", dir], { readSecret: async () => `${FAKE_TOKEN}\n` });
    expect(printed()).toContain("Bot token saved");
    expect(`${printed()}${err.join("")}`).not.toContain(FAKE_TOKEN);
    expect(readFileSync(assistantBotTokenPath(dir), "utf8").trim()).toBe(FAKE_TOKEN);
    if (process.platform !== "win32") expect(statSync(assistantBotTokenPath(dir)).mode & 0o077).toBe(0);
  });

  test("a value that is not token-shaped is refused without echoing it", async () => {
    const wrong = "definitely-not-a-token-value";
    await assistantCommand(["telegram", "set-token", "--dir", dir], { readSecret: async () => wrong });
    expect(process.exitCode).toBe(1);
    expect(`${printed()}${err.join("")}`).not.toContain(wrong);
  });

  test("a failing prompt reports that the token was not read", async () => {
    await assistantCommand(["telegram", "set-token", "--dir", dir], {
      readSecret: async () => {
        throw new Error(`cancelled ${FAKE_TOKEN}`);
      },
    });
    expect(process.exitCode).toBe(1);
    expect(`${printed()}${err.join("")}`).not.toContain(FAKE_TOKEN);
  });

  test("status never shows the token or the user ids once Telegram is set up", async () => {
    await assistantCommand(["telegram", "set-token", "--dir", dir], { readSecret: async () => FAKE_TOKEN });
    await assistantCommand(["telegram", "set-chat", "-1003908750902", "4242,4343", "--dir", dir]);
    out.length = 0;
    await assistantCommand(["status", "--json", "--dir", dir]);
    const view = JSON.parse(printed()) as AssistantStatusView;
    expect(view.telegram).toBe("configured");
    expect(view.tokenSet).toBe(true);
    expect(printed()).not.toContain(FAKE_TOKEN);
    expect(printed()).not.toContain("4242");
  });

  test("status says the token is set before the chat is, and not set for a file others can read", async () => {
    await assistantCommand(["telegram", "set-token", "--dir", dir], { readSecret: async () => FAKE_TOKEN });
    out.length = 0;
    await assistantCommand(["status", "--json", "--dir", dir]);
    const view = JSON.parse(printed()) as AssistantStatusView;
    expect(view.telegram).toBe("not-configured");
    expect(view.tokenSet).toBe(true);
    expect(printed()).not.toContain(FAKE_TOKEN);
    if (process.platform !== "win32") {
      chmodSync(assistantBotTokenPath(dir), 0o644);
      out.length = 0;
      await assistantCommand(["status", "--json", "--dir", dir]);
      expect((JSON.parse(printed()) as AssistantStatusView).tokenSet).toBe(false);
    }
  });

  test("set-chat writes the chat and the allowed users into config.json", async () => {
    await assistantCommand(["telegram", "set-chat", "-1003908750902", "4242, 4343", "--dir", dir]);
    expect(printed()).toContain("2 allowed users");
    expect(printed()).toContain("applies immediately");
    const config = JSON.parse(readFileSync(assistantConfigPath(dir), "utf8")) as { telegram: { chatId: number; allowedUserIds: number[] } };
    expect(config.telegram.chatId).toBe(-1003908750902);
    expect(config.telegram.allowedUserIds).toEqual([4242, 4343]);
  });

  test("set-chat refuses a missing list and non-numeric ids", async () => {
    await assistantCommand(["telegram", "set-chat", "-100123", "--dir", dir]);
    expect(err.join("\n")).toContain("Usage: keryx assistant telegram set-chat");
    expect(process.exitCode).toBe(1);
    err.length = 0;
    await assistantCommand(["telegram", "set-chat", "-100123", "abc", "--dir", dir]);
    expect(err.join("\n")).toContain("whole numbers");
    err.length = 0;
    await assistantCommand(["telegram", "set-chat", "-100123", "42,-5", "--dir", dir]);
    expect(err.join("\n")).toContain("whole numbers");
  });

  test("an unknown telegram subcommand is refused", async () => {
    await assistantCommand(["telegram", "reset", "--dir", dir]);
    expect(err.join("\n")).toContain("Unknown assistant telegram subcommand: reset");
    expect(process.exitCode).toBe(1);
  });
});

// AC7 (flow 541, task T9): config.json is written only through the loader's own validator; a refused
// key or value is named and leaves the file exactly as it was; the bot token is read on stdin only.
describe("config set and telegram set-users|set-topic (AC7)", () => {
  type ConfigDoc = { deadlineSeconds?: number; tiers?: Record<string, string>; telegram?: Record<string, unknown> };
  const readConfig = (): ConfigDoc => JSON.parse(readFileSync(assistantConfigPath(dir), "utf8")) as ConfigDoc;
  const snapshot = (): string | null => (existsSync(assistantConfigPath(dir)) ? readFileSync(assistantConfigPath(dir), "utf8") : null);

  /** A config.json with every section filled, so a refused write has something to leave alone. */
  function seedConfig(): string {
    ensureAssistantDir(dir);
    const text = `${JSON.stringify({ telegram: { chatId: -100123, allowedUserIds: [4242] }, deadlineSeconds: 90, breaker: { consecutive: 3, flood: 20 } }, null, 2)}\n`;
    writeFileSync(assistantConfigPath(dir), text, { mode: 0o600 });
    return text;
  }

  test.each(["addressBook", "service", "capabilities", "doneCard", "approvalCard"])("config set switches.%s says it takes a restart, never that it applies at once", async (name) => {
    seedConfig();
    out.length = 0;
    await assistantCommand(["config", "set", `switches.${name}`, "off", "--dir", dir]);
    expect(printed()).toContain("keryx assistant stop and then keryx assistant start");
    expect(printed()).not.toContain("applies immediately");
  });

  test("each settable key is written, validated by the loader, and the other keys keep their values", async () => {
    seedConfig();
    for (const [key, value] of [
      ["deadlineSeconds", "60"],
      ["tiers.triage", "standard"],
      ["tiers.judgement", "light"],
      ["telegram.topicName", "Studio Mac assistant"],
    ] as const) {
      await assistantCommand(["config", "set", key, value, "--dir", dir]);
      expect({ key, exit: process.exitCode ?? 0 }).toEqual({ key, exit: 0 });
    }
    expect(printed()).toContain("Saved deadlineSeconds in config.json.");
    const doc = readConfig();
    expect(doc.deadlineSeconds).toBe(60);
    expect(doc.tiers).toEqual({ triage: "standard", judgement: "light" });
    expect(doc.telegram).toEqual({ chatId: -100123, allowedUserIds: [4242], topicName: "Studio Mac assistant" });
    const loaded = loadAssistantConfig(dir);
    expect(loaded).toMatchObject({ ok: true, config: { deadlineSeconds: 60, breaker: { consecutive: 3, flood: 20 } } });
    if (process.platform !== "win32") expect(statSync(assistantConfigPath(dir)).mode & 0o077).toBe(0);
  });

  // Review r1 F-064 (operator: the assistant chat gets its own provider and model, chosen in Settings →
  // Assistant). The pair goes through `config set-chat-model`, the same validated write; empty means not chosen.
  test("the chat pair is written, shown by config show --json, and cleared by empty values", async () => {
    const before = seedConfig();
    await assistantCommand(["config", "set-chat-model", "anthropic", "claude-opus-5-5", "--dir", dir]);
    expect(process.exitCode ?? 0).toBe(0);
    expect(printed()).toContain("Saved chat.provider and chat.model in config.json.");
    const doc = readConfig() as ConfigDoc & { chat?: Record<string, unknown> };
    expect(doc.chat).toEqual({ provider: "anthropic", model: "claude-opus-5-5" });
    // The other keys keep their values.
    expect(doc.telegram).toEqual({ chatId: -100123, allowedUserIds: [4242] });
    expect(doc.deadlineSeconds).toBe(90);
    expect(loadAssistantConfig(dir)).toMatchObject({ ok: true, config: { chat: { provider: "anthropic", model: "claude-opus-5-5" } } });

    out.length = 0;
    await assistantCommand(["config", "show", "--json", "--dir", dir]);
    expect((JSON.parse(printed()) as { config: { chat: unknown } }).config.chat).toEqual({ provider: "anthropic", model: "claude-opus-5-5" });
    out.length = 0;
    await assistantCommand(["config", "show", "--dir", dir]);
    expect(printed()).toContain("chat.provider: anthropic");
    expect(printed()).toContain("chat.model: claude-opus-5-5");

    // Empty: not chosen.
    await assistantCommand(["config", "set-chat-model", "", "", "--dir", dir]);
    expect(process.exitCode ?? 0).toBe(0);
    out.length = 0;
    await assistantCommand(["config", "show", "--json", "--dir", dir]);
    expect((JSON.parse(printed()) as { config: { chat: unknown } }).config.chat).toEqual({ provider: null, model: null });
    expect(before).not.toBe(snapshot());
  });

  // Review r2 F-014, F-032 (owner decision 2026-12-16): a lone chat.provider or chat.model write is refused; the pair is
  // one choice and has one verb.
  test("config set chat.provider and chat.model are refused with a hint to set-chat-model, and the file stays", async () => {
    const before = seedConfig();
    for (const [key, value] of [
      ["chat.provider", "anthropic"],
      ["chat.model", "claude-opus-5-5"],
      ["chat.model", ""],
      ["chat.provider", ""],
    ] as const) {
      err.length = 0;
      process.exitCode = 0;
      await assistantCommand(["config", "set", key, value, "--dir", dir]);
      expect({ key, value, exit: process.exitCode }).toEqual({ key, value, exit: 1 });
      expect(err.join("\n")).toContain(key);
      expect(err.join("\n")).toContain("config set-chat-model");
      expect(err.join("\n")).toContain("config.json is unchanged");
      expect(snapshot()).toBe(before);
    }
  });

  test("the help no longer lists the chat keys as config set keys, and points to set-chat-model for them", async () => {
    await assistantCommand(["--help"]);
    const text = printed();
    const keys = /config set changes one setting of config\.json: (.*?)\. The value is/s.exec(text)?.[1] ?? "";
    expect(keys).toContain("deadlineSeconds");
    expect(keys).not.toContain("chat.");
    expect(text).toContain("config set-chat-model");
  });

  // Review r2 F-018: the chat's provider and model are one choice. Two `config set` calls left a window in which a new
  // chat session read a pair nobody chose; `config set-chat-model` writes both in one locked, validated edit.
  test("R2 F-018: config set-chat-model writes the provider and model in one edit and keeps the other keys", async () => {
    seedConfig();
    await assistantCommand(["config", "set-chat-model", "anthropic", "opus", "--dir", dir]);
    out.length = 0;
    await assistantCommand(["config", "set-chat-model", "ollama", "qwen", "--dir", dir]);
    expect(process.exitCode ?? 0).toBe(0);
    expect(printed()).toContain("Saved chat.provider and chat.model in config.json.");
    expect(printed()).toContain("applies immediately");
    const doc = readConfig() as ConfigDoc & { chat?: Record<string, unknown> };
    expect(doc.chat).toEqual({ provider: "ollama", model: "qwen" });
    expect(doc.telegram).toEqual({ chatId: -100123, allowedUserIds: [4242] });
    expect(doc.deadlineSeconds).toBe(90);
    // Both empty: not chosen.
    await assistantCommand(["config", "set-chat-model", "", "", "--dir", dir]);
    expect(process.exitCode ?? 0).toBe(0);
    expect(loadAssistantConfig(dir)).toMatchObject({ ok: true, config: { chat: { provider: null, model: null } } });
  });

  test("R2 F-018: an invalid pair is refused by name and neither key is written", async () => {
    seedConfig();
    await assistantCommand(["config", "set-chat-model", "anthropic", "opus", "--dir", dir]);
    const before = snapshot();
    for (const [provider, model, named] of [
      ["ollama", "bad name", "chat.model must be empty or a name of at most 200 characters with no spaces"],
      ["bad provider", "qwen", "chat.provider must be empty or a name"],
      ["", "qwen", "chat.model needs chat.provider"],
    ] as const) {
      err.length = 0;
      process.exitCode = 0;
      await assistantCommand(["config", "set-chat-model", provider, model, "--dir", dir]);
      expect({ provider, model, exit: process.exitCode }).toEqual({ provider, model, exit: 1 });
      expect(err.join("\n")).toContain(named);
      expect(err.join("\n")).toContain("config.json is unchanged");
      expect(snapshot()).toBe(before);
    }
  });

  test("R2 F-018: with the expected pair, a pair changed since it was read is refused (stale) inside the lock and nothing is written", async () => {
    seedConfig();
    await assistantCommand(["config", "set-chat-model", "anthropic", "opus", "--dir", dir]);
    // The assistant chat's own model switch writes ollama/qwen after Settings read anthropic/opus.
    await assistantCommand(["config", "set-chat-model", "ollama", "qwen", "--dir", dir]);
    const before = snapshot();
    err.length = 0;
    await assistantCommand(["config", "set-chat-model", "anthropic", "sonnet", "--expected-provider", "anthropic", "--expected-model", "opus", "--dir", dir]);
    expect(process.exitCode).toBe(1);
    expect(err.join("\n")).toContain("Not saved (stale)");
    expect(err.join("\n")).toContain("ollama/qwen");
    expect(err.join("\n")).toContain("anthropic/opus");
    expect(err.join("\n")).toContain("config.json is unchanged");
    expect(snapshot()).toBe(before);

    // Expecting the pair now saved writes over it; an empty expected value means not chosen.
    process.exitCode = 0;
    await assistantCommand(["config", "set-chat-model", "anthropic", "sonnet", "--expected-provider=ollama", "--expected-model=qwen", "--dir", dir]);
    expect(process.exitCode ?? 0).toBe(0);
    expect(loadAssistantConfig(dir)).toMatchObject({ ok: true, config: { chat: { provider: "anthropic", model: "sonnet" } } });
    await assistantCommand(["config", "set-chat-model", "", "", "--expected-provider=anthropic", "--expected-model=sonnet", "--dir", dir]);
    await assistantCommand(["config", "set-chat-model", "ollama", "qwen", "--expected-provider=", "--expected-model=", "--dir", dir]);
    expect(process.exitCode ?? 0).toBe(0);
    expect(loadAssistantConfig(dir)).toMatchObject({ ok: true, config: { chat: { provider: "ollama", model: "qwen" } } });
  });

  test("R2 F-018: config set-chat-model refuses a missing word, one expected key without the other, and unknown flags", async () => {
    seedConfig();
    const before = snapshot();
    await assistantCommand(["config", "set-chat-model", "ollama", "--dir", dir]);
    expect(err.join("\n")).toContain("Usage: keryx assistant config set-chat-model <provider> <model>");
    expect(process.exitCode).toBe(1);
    err.length = 0;
    process.exitCode = 0;
    await assistantCommand(["config", "set-chat-model", "ollama", "qwen", "--expected-provider", "anthropic", "--dir", dir]);
    expect(process.exitCode).toBe(1);
    expect(err.join("\n")).toContain("--expected-provider and --expected-model go together");
    expect(snapshot()).toBe(before);
    await expect(assistantCommand(["config", "set-chat-model", "ollama", "qwen", "--force"])).rejects.toThrow("--force");
  });

  test("an unknown key is refused by name, exits 1, and the file is left byte for byte", async () => {
    const before = seedConfig();
    for (const key of ["model", "breaker.flood", "telegram.chatId", "telegram.allowedUserIds", "tiers", "deadlineseconds", "chat", "chat.temperature"]) {
      err.length = 0;
      process.exitCode = 0;
      await assistantCommand(["config", "set", key, "1", "--dir", dir]);
      expect({ key, exit: process.exitCode }).toEqual({ key, exit: 1 });
      expect(err.join("\n")).toContain(`unknown config key "${key}"`);
      expect(snapshot()).toBe(before);
    }
  });

  test("an unknown key with no config.json yet creates no file", async () => {
    await assistantCommand(["config", "set", "model", "gpt", "--dir", dir]);
    expect(process.exitCode).toBe(1);
    expect(snapshot()).toBeNull();
  });

  test("an invalid value is refused with the loader's named error and the file is unchanged", async () => {
    const before = seedConfig();
    const cases: ReadonlyArray<readonly [string, string, string]> = [
      ["deadlineSeconds", "-1", "deadlineSeconds must be a whole number from 0 (no deadline) to 3600"],
      ["deadlineSeconds", "3601", "deadlineSeconds must be a whole number from 0 (no deadline) to 3600"],
      ["deadlineSeconds", "abc", "deadlineSeconds must be a whole number"],
      ["deadlineSeconds", "0x10", "deadlineSeconds must be a whole number"],
      ["deadlineSeconds", "1.5", "deadlineSeconds must be a whole number"],
      ["tiers.triage", "gpt-5", 'tiers.triage must be "light" or "standard"'],
      ["tiers.judgement", "", 'tiers.judgement must be "light" or "standard"'],
      ["telegram.topicName", "   ", "telegram.topicName must be a non-empty string"],
      ["telegram.topicName", "t".repeat(129), "telegram.topicName must be a non-empty string of at most 128 characters"],
    ];
    for (const [key, value, named] of cases) {
      err.length = 0;
      process.exitCode = 0;
      await assistantCommand(["config", "set", key, value, "--dir", dir]);
      expect({ key, value, exit: process.exitCode }).toEqual({ key, value, exit: 1 });
      expect(err.join("\n")).toContain(named);
      expect(err.join("\n")).toContain("config.json is unchanged");
      expect(snapshot()).toBe(before);
    }
  });

  test("a config.json that is already invalid is not overwritten by a valid set", async () => {
    ensureAssistantDir(dir);
    writeFileSync(assistantConfigPath(dir), '{ "model": "x" }\n', { mode: 0o600 });
    await assistantCommand(["config", "set", "deadlineSeconds", "60", "--dir", dir]);
    expect(process.exitCode).toBe(1);
    expect(err.join("\n")).toContain('unknown key "model"');
    expect(snapshot()).toBe('{ "model": "x" }\n');
  });

  test("config set refuses a missing value, an extra word and an unknown subcommand", async () => {
    await assistantCommand(["config", "set", "deadlineSeconds", "--dir", dir]);
    expect(err.join("\n")).toContain("Usage: keryx assistant config set <key> <value>");
    expect(process.exitCode).toBe(1);
    err.length = 0;
    await assistantCommand(["config", "set", "deadlineSeconds", "60", "70", "--dir", dir]);
    expect(err.join("\n")).toContain("Usage: keryx assistant config set");
    err.length = 0;
    await assistantCommand(["config", "get", "deadlineSeconds", "--dir", dir]);
    expect(err.join("\n")).toContain("Unknown assistant config subcommand: get");
    expect(snapshot()).toBeNull();
    await expect(assistantCommand(["config", "set", "deadlineSeconds", "60", "--force"])).rejects.toThrow("--force");
  });

  test("set-users replaces the allowed users and keeps the chat", async () => {
    seedConfig();
    await assistantCommand(["telegram", "set-users", "5151, 6161", "--dir", dir]);
    expect(process.exitCode ?? 0).toBe(0);
    expect(printed()).toContain("2 users");
    expect(readConfig().telegram).toEqual({ chatId: -100123, allowedUserIds: [5151, 6161] });
    // Ids are counted, never printed.
    expect(printed()).not.toContain("5151");
  });

  test("set-users refuses a non-numeric, zero, negative or hex id and leaves the file", async () => {
    const before = seedConfig();
    for (const list of ["4242,abc", "0", "4242,-5", "0x10", "4242,,4343"]) {
      err.length = 0;
      process.exitCode = 0;
      await assistantCommand(["telegram", "set-users", list, "--dir", dir]);
      expect({ list, exit: process.exitCode }).toEqual({ list, exit: 1 });
      expect(err.join("\n")).toContain("telegram.allowedUserIds must be a non-empty list of positive whole numbers");
      expect(snapshot()).toBe(before);
    }
    err.length = 0;
    await assistantCommand(["telegram", "set-users", "--dir", dir]);
    expect(err.join("\n")).toContain("Usage: keryx assistant telegram set-users");
  });

  test("set-topic writes telegram.topicName through the same validator", async () => {
    seedConfig();
    await assistantCommand(["telegram", "set-topic", "Studio assistant", "--dir", dir]);
    expect(process.exitCode ?? 0).toBe(0);
    expect(readConfig().telegram).toMatchObject({ chatId: -100123, topicName: "Studio assistant" });
    const before = snapshot();
    err.length = 0;
    await assistantCommand(["telegram", "set-topic", "x".repeat(129), "--dir", dir]);
    expect(process.exitCode).toBe(1);
    expect(err.join("\n")).toContain("telegram.topicName");
    expect(snapshot()).toBe(before);
    err.length = 0;
    await assistantCommand(["telegram", "set-topic", "Studio", "assistant", "--dir", dir]);
    expect(err.join("\n")).toContain("quote a name with spaces");
    expect(snapshot()).toBe(before);
  });

  test("set-chat still validates and keeps a topic set earlier", async () => {
    await assistantCommand(["telegram", "set-topic", "Studio assistant", "--dir", dir]);
    await assistantCommand(["telegram", "set-chat", "-100777", "4242", "--dir", dir]);
    expect(readConfig().telegram).toEqual({ topicName: "Studio assistant", chatId: -100777, allowedUserIds: [4242] });
  });

  // Review r1 F-011 (Telegram half) and Model and timing: each write takes the values its caller read and keryx compares
  // them with the stored ones inside the config write lock. A value that moved is refused "(stale)", exit 1, and nothing
  // is written. Port of the recheck scenario t22: Settings read chat -100111 users 11,12, another editor ran
  // `telegram set-users 11`, then Settings' `set-chat -100222 11,12` ran.
  test("F-011: set-chat with the chat and users it read is refused (stale) when another editor changed the users since", async () => {
    await assistantCommand(["telegram", "set-chat", "-100111", "11,12", "--dir", dir]);
    await assistantCommand(["telegram", "set-users", "11", "--dir", dir]);
    const before = snapshot();
    err.length = 0;
    out.length = 0;
    await assistantCommand(["telegram", "set-chat", "-100222", "11,12", "--expected-chat", "-100111", "--expected-users", "11,12", "--dir", dir]);
    expect(process.exitCode).toBe(1);
    expect(err.join("\n")).toContain("Not saved (stale)");
    expect(err.join("\n")).toContain("telegram.allowedUserIds");
    expect(err.join("\n")).toContain("config.json is unchanged");
    expect(printed()).toBe("");
    expect(snapshot()).toBe(before);
    expect(readConfig().telegram).toEqual({ chatId: -100111, allowedUserIds: [11] });

    // Expecting what is stored now writes; the list may be spaced, and the `=` spelling works.
    process.exitCode = 0;
    await assistantCommand(["telegram", "set-chat", "-100222", "11,12", "--expected-chat=-100111", "--expected-users=11", "--dir", dir]);
    expect(process.exitCode ?? 0).toBe(0);
    expect(readConfig().telegram).toEqual({ chatId: -100222, allowedUserIds: [11, 12] });
  });

  test("F-011: set-chat expecting no chat (an empty value) is refused once a chat is set, and written while none is", async () => {
    await assistantCommand(["telegram", "set-chat", "-100333", "7", "--expected-chat=", "--expected-users=", "--dir", dir]);
    expect(process.exitCode ?? 0).toBe(0);
    expect(readConfig().telegram).toEqual({ chatId: -100333, allowedUserIds: [7] });
    const before = snapshot();
    err.length = 0;
    await assistantCommand(["telegram", "set-chat", "-100444", "8", "--expected-chat=", "--expected-users=", "--dir", dir]);
    expect(process.exitCode).toBe(1);
    expect(err.join("\n")).toContain("Not saved (stale)");
    expect(err.join("\n")).toContain("telegram.chatId is now -100333, not not set as expected");
    expect(snapshot()).toBe(before);
  });

  test("F-011: set-users and set-topic with the value they read are refused (stale) when it moved, and write when it did not", async () => {
    seedConfig();
    await assistantCommand(["telegram", "set-topic", "Ops", "--dir", dir]);
    // Another editor narrows the users and renames the topic after the read.
    await assistantCommand(["telegram", "set-users", "4242", "--dir", dir]);
    await assistantCommand(["telegram", "set-topic", "Desk", "--dir", dir]);
    const before = snapshot();
    for (const args of [
      ["telegram", "set-users", "4242,5151", "--expected-users", "4242, 6161"],
      ["telegram", "set-topic", "Team", "--expected-topic", "Ops"],
      ["telegram", "set-topic", "Team", "--expected-topic="],
    ]) {
      err.length = 0;
      process.exitCode = 0;
      await assistantCommand([...args, "--dir", dir]);
      expect({ args, exit: process.exitCode }).toEqual({ args, exit: 1 });
      expect(err.join("\n")).toContain("Not saved (stale)");
      expect(err.join("\n")).toContain("config.json is unchanged");
      expect(snapshot()).toBe(before);
    }
    expect(err.join("\n")).toContain("telegram.topicName is now Desk, not not set as expected");

    process.exitCode = 0;
    await assistantCommand(["telegram", "set-users", "4242,5151", "--expected-users", "4242", "--dir", dir]);
    await assistantCommand(["telegram", "set-topic", "Team", "--expected-topic", "Desk", "--dir", dir]);
    expect(process.exitCode ?? 0).toBe(0);
    expect(readConfig().telegram).toEqual({ chatId: -100123, allowedUserIds: [4242, 5151], topicName: "Team" });
  });

  test("F-011: config set with the value it read (--expected) is refused (stale) when the key moved; the defaults count as read", async () => {
    // No config.json yet: what `config show` printed is the defaults (deadline 0, triage light).
    await assistantCommand(["config", "set", "deadlineSeconds", "300", "--expected", "0", "--dir", dir]);
    expect(process.exitCode ?? 0).toBe(0);
    // Another editor sets the deadline to 900 after Model and timing read 300.
    await assistantCommand(["config", "set", "deadlineSeconds", "900", "--dir", dir]);
    const before = snapshot();
    for (const args of [
      ["config", "set", "deadlineSeconds", "600", "--expected", "300"],
      ["config", "set", "tiers.triage", "standard", "--expected=standard"],
    ]) {
      err.length = 0;
      process.exitCode = 0;
      await assistantCommand([...args, "--dir", dir]);
      expect({ args, exit: process.exitCode }).toEqual({ args, exit: 1 });
      expect(err.join("\n")).toContain("Not saved (stale)");
      expect(err.join("\n")).toContain("config.json is unchanged");
      expect(snapshot()).toBe(before);
    }
    expect(err.join("\n")).toContain("tiers.triage is now light, not standard as expected");

    process.exitCode = 0;
    await assistantCommand(["config", "set", "deadlineSeconds", "600", "--expected=900", "--dir", dir]);
    await assistantCommand(["config", "set", "tiers.triage", "standard", "--expected", "light", "--dir", dir]);
    expect(process.exitCode ?? 0).toBe(0);
    expect(loadAssistantConfig(dir)).toMatchObject({ ok: true, config: { deadlineSeconds: 600, tiers: { triage: "standard" } } });
  });

  test("F-011: an expected flag with no value or an unreadable value, or one expected half of set-chat, is refused before anything is written", async () => {
    const before = seedConfig();
    const cases: ReadonlyArray<readonly [readonly string[], string]> = [
      [["telegram", "set-chat", "-100222", "11", "--expected-chat", "-100123"], "--expected-chat and --expected-users go together"],
      [["telegram", "set-chat", "-100222", "11", "--expected-users=4242"], "--expected-chat and --expected-users go together"],
      [["telegram", "set-chat", "-100222", "11", "--expected-chat=abc", "--expected-users=4242"], "--expected-chat"],
      [["telegram", "set-users", "11", "--expected-users=4242,x"], "--expected-users"],
      [["telegram", "set-users", "11", "--expected-users"], "--expected-users"],
      [["telegram", "set-topic", "Team", "--expected-topic"], "--expected-topic"],
      [["config", "set", "deadlineSeconds", "60", "--expected"], "--expected"],
      [["config", "set", "deadlineSeconds", "60", "--expected=1.5"], "--expected"],
    ];
    for (const [args, named] of cases) {
      err.length = 0;
      process.exitCode = 0;
      await assistantCommand([...args, "--dir", dir]);
      expect({ args, exit: process.exitCode }).toEqual({ args, exit: 1 });
      expect(err.join("\n")).toContain(named);
      expect(err.join("\n")).toContain("Nothing was written");
      expect(snapshot()).toBe(before);
    }
  });

  test("F-011: the help names the expected-value flags of the Telegram verbs and of config set", async () => {
    await assistantCommand([]);
    const text = printed();
    expect(text).toContain("keryx assistant telegram set-chat <chatId> <allowedUserId,allowedUserId,...> [--expected-chat <id> --expected-users <list>]");
    expect(text).toContain("keryx assistant telegram set-users <allowedUserId,allowedUserId,...> [--expected-users <list>]");
    expect(text).toContain('keryx assistant telegram set-topic "<topic name>" [--expected-topic <name>]');
    expect(text).toContain("keryx assistant config set <key> <value> [--expected <value>]");
  });

  test("set-token takes the token on stdin only: a token in argv is refused unread and never echoed", async () => {
    let asked = false;
    const readSecret = async (): Promise<string> => {
      asked = true;
      return FAKE_TOKEN;
    };
    for (const argv of [[FAKE_TOKEN], [`--token=${FAKE_TOKEN}`], ["--token", FAKE_TOKEN]]) {
      out.length = 0;
      err.length = 0;
      process.exitCode = 0;
      await assistantCommand(["telegram", "set-token", ...argv, "--dir", dir], { readSecret });
      expect(process.exitCode).toBe(1);
      expect(err.join("\n")).toContain("standard input only");
      expect(`${printed()}${err.join("")}`).not.toContain(FAKE_TOKEN);
      expect(`${printed()}${err.join("")}`).not.toContain("FAKE_TEST_VALUE");
    }
    expect(asked).toBe(false);
    expect(existsSync(assistantBotTokenPath(dir))).toBe(false);
  });

  test("no write verb prints the token or writes it into config.json", async () => {
    await assistantCommand(["telegram", "set-token", "--dir", dir], { readSecret: async () => FAKE_TOKEN });
    await assistantCommand(["telegram", "set-chat", "-100123", "4242", "--dir", dir]);
    await assistantCommand(["telegram", "set-users", "4242,4343", "--dir", dir]);
    await assistantCommand(["telegram", "set-topic", "T", "--dir", dir]);
    await assistantCommand(["config", "set", "deadlineSeconds", "30", "--dir", dir]);
    expect(`${printed()}${err.join("")}`).not.toContain(FAKE_TOKEN);
    expect(readFileSync(assistantConfigPath(dir), "utf8")).not.toContain(FAKE_TOKEN);
  });
});

// Flow 541, task T12: `config show` reads config.json back through the loader, for the Desktop
// Settings → Assistant tab. It prints settings only: config.json never holds the token.
describe("config show", () => {
  interface ConfigShowOk {
    schemaVersion: 1;
    outcome: "ok";
    path: string;
    source: "defaults" | "file";
    config: {
      deadlineSeconds: number;
      relayDesktopSessions: boolean;
      switches: { addressBook: boolean; service: boolean; capabilities: boolean; doneCard: boolean; approvalCard: boolean };
      switchesFromEnv: Record<string, boolean>;
      tiers: { triage: string; judgement: string };
      breaker: { consecutive: number; flood: number };
      telegram: { chatId: number | null; allowedUserIds: number[]; topicName: string | null };
      chat: { provider: string | null; model: string | null };
      digest: { enabled: boolean; time: string };
    };
  }

  test("--json with no file prints the defaults, source defaults, exit 0", async () => {
    await assistantCommand(["config", "show", "--json", "--dir", dir]);
    const view = JSON.parse(printed()) as ConfigShowOk;
    expect(view).toEqual({
      schemaVersion: 1,
      outcome: "ok",
      path: assistantConfigPath(dir),
      source: "defaults",
      config: {
        deadlineSeconds: 0,
        relayDesktopSessions: true,
        switches: { addressBook: true, service: true, capabilities: false, doneCard: true, approvalCard: true },
        switchesFromEnv: {},
        tiers: { triage: "light", judgement: "standard" },
        breaker: { consecutive: 3, flood: 20 },
        telegram: { chatId: null, allowedUserIds: [], topicName: null },
        chat: { provider: null, model: null },
        digest: { enabled: true, time: "09:00" },
      },
    });
    expect(process.exitCode ?? 0).toBe(0);
  });

  test("--json shows what the write verbs saved, and never the token", async () => {
    await assistantCommand(["telegram", "set-token", "--dir", dir], { readSecret: async () => FAKE_TOKEN });
    await assistantCommand(["telegram", "set-chat", "-100123", "4242,4343", "--dir", dir]);
    await assistantCommand(["telegram", "set-topic", "Studio assistant", "--dir", dir]);
    await assistantCommand(["config", "set", "deadlineSeconds", "300", "--dir", dir]);
    await assistantCommand(["config", "set", "tiers.triage", "standard", "--dir", dir]);
    out.length = 0;
    await assistantCommand(["config", "show", "--json", "--dir", dir]);
    const view = JSON.parse(printed()) as ConfigShowOk;
    expect(view.source).toBe("file");
    expect(view.config).toEqual({
      deadlineSeconds: 300,
      relayDesktopSessions: true,
      switches: { addressBook: true, service: true, capabilities: false, doneCard: true, approvalCard: true },
      switchesFromEnv: {},
      tiers: { triage: "standard", judgement: "standard" },
      breaker: { consecutive: 3, flood: 20 },
      telegram: { chatId: -100123, allowedUserIds: [4242, 4343], topicName: "Studio assistant" },
      chat: { provider: null, model: null },
      digest: { enabled: true, time: "09:00" },
    });
    expect(printed()).not.toContain(FAKE_TOKEN);
    expect(printed()).not.toContain("FAKE_TEST_VALUE");
  });

  test("plain text names every setting, says what is not set, and never prints the token", async () => {
    await assistantCommand(["telegram", "set-token", "--dir", dir], { readSecret: async () => FAKE_TOKEN });
    out.length = 0;
    await assistantCommand(["config", "show", "--dir", dir]);
    const text = printed();
    expect(text).toContain(`Config file: none at ${assistantConfigPath(dir)}; the defaults apply.`);
    expect(text).toContain("deadlineSeconds: 0 (no deadline)");
    expect(text).toContain("relayDesktopSessions: true");
    expect(text).toContain("switches.addressBook: true");
    expect(text).toContain("switches.service: true");
    expect(text).toContain("tiers.triage: light");
    expect(text).toContain("tiers.judgement: standard");
    expect(text).toContain("telegram.chatId: (not set)");
    expect(text).toContain("telegram.allowedUserIds: (not set)");
    expect(text).toContain("telegram.topicName: (default)");
    expect(text).toContain("chat.provider: (not chosen)");
    expect(text).toContain("chat.model: (not chosen)");
    expect(text).toContain("digest.time: 09:00 (local time)");
    expect(text).not.toContain(FAKE_TOKEN);
    expect(process.exitCode ?? 0).toBe(0);
  });

  test("an invalid config.json is reported with its reason: exit 1, and --json prints the failure view", async () => {
    ensureAssistantDir(dir);
    writeFileSync(assistantConfigPath(dir), '{ "model": "x" }\n', { mode: 0o600 });
    await assistantCommand(["config", "show", "--dir", dir]);
    expect(err.join("\n")).toContain('unknown key "model"');
    expect(process.exitCode).toBe(1);
    process.exitCode = 0;
    await assistantCommand(["config", "show", "--json", "--dir", dir]);
    expect(JSON.parse(printed())).toEqual({ schemaVersion: 1, outcome: "invalid", path: assistantConfigPath(dir), detail: 'config.json: unknown key "model"' });
    expect(process.exitCode).toBe(1);
  });

  test("a config.json that cannot be read is exit 2 (cannot tell)", async () => {
    ensureAssistantDir(dir);
    // A directory where the file should be: present, and not readable as a file.
    mkdirSync(assistantConfigPath(dir));
    await assistantCommand(["config", "show", "--json", "--dir", dir]);
    expect((JSON.parse(printed()) as { outcome: string }).outcome).toBe("unreadable");
    expect(process.exitCode).toBe(2);
  });

  test("config show takes no other words and refuses unknown flags", async () => {
    await assistantCommand(["config", "show", "deadlineSeconds", "--dir", dir]);
    expect(err.join("\n")).toContain("Usage: keryx assistant config show [--json]");
    expect(process.exitCode).toBe(1);
    await expect(assistantCommand(["config", "show", "--bogus"])).rejects.toThrow("--bogus");
  });
});

describe("run (hidden)", () => {
  test("passes the hidden --dir through and aborts the signal on SIGTERM", async () => {
    const target = new EventEmitter();
    let received: RunAssistantOptions | undefined;
    const run = (options: RunAssistantOptions): Promise<RunAssistantResult> => {
      received = options;
      return new Promise((resolve) => {
        options.signal?.addEventListener("abort", () => resolve({ ok: true, ticks: 1 }), { once: true });
      });
    };
    const finished = assistantCommand(["run", "--dir", dir], { run, signalTarget: target });
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(received?.dir).toBe(dir);
    expect(received?.signal?.aborted).toBe(false);
    target.emit("SIGTERM");
    await finished;
    expect(received?.signal?.aborted).toBe(true);
    expect(target.listenerCount("SIGTERM")).toBe(0);
    expect(target.listenerCount("SIGINT")).toBe(0);
  });

  test("SIGINT aborts too, and an already-running refusal exits 1", async () => {
    const target = new EventEmitter();
    const run = async (options: RunAssistantOptions): Promise<RunAssistantResult> => {
      target.emit("SIGINT");
      expect(options.signal?.aborted).toBe(true);
      return { ok: false, reason: "already-running", pid: 99 };
    };
    await assistantCommand(["run"], { run, signalTarget: target });
    expect(err.join("\n")).toContain("already running (pid 99)");
    expect(process.exitCode).toBe(1);
  });
});

describe("audit (assistant v2 P4, ADR-0003)", () => {
  function recordCommands(): void {
    let t = Date.parse("2026-12-20T10:00:00.000Z");
    const journal = new ShellAuditJournal({ store: fileShellAuditStore(dir), onError: (m) => { throw new Error(m); }, now: () => new Date((t += 60_000)) });
    const run = (command: string, approval: ShellAuditApproval = { via: "mode" }): void =>
      journal.end(journal.start({ sessionId: "chat-1", command, cwd: "/home/me/.keryx/assistant", mode: "trust", approval }), { status: "exited", exitCode: 0, isError: false, output: "ok" });
    run("cd /work/alpha && git status");
    run("cd /work/beta && bun test", { via: "card", requestId: "acp-agent-2", recordId: "rec-9", by: "owner", where: "desktop", decision: "allow" });
  }

  test("lists the chat's commands newest first, with the approval and the folder", async () => {
    recordCommands();
    await assistantCommand(["audit", "--dir", dir]);
    const text = printed();
    expect(text.indexOf("cd /work/beta && bun test")).toBeLessThan(text.indexOf("cd /work/alpha && git status"));
    expect(text).toContain("exit 0  card: allowed in desktop [request rec-9] (trust)");
    expect(text).toContain("exit 0  auto (trust)");
    expect(text).toContain("  in /work/alpha (cwd /home/me/.keryx/assistant)");
    expect(process.exitCode ?? 0).toBe(0);
  });

  test("--json, --project and --since filter and print the records", async () => {
    recordCommands();
    await assistantCommand(["audit", "--json", "--project", "alpha", "--dir", dir]);
    const view = JSON.parse(printed()) as { records: { command: string; end: { outputBytes: number; outputTail: string } }[]; problems: string[] };
    expect(view.records.map((r) => r.command)).toEqual(["cd /work/alpha && git status"]);
    expect(view.records[0]?.end).toMatchObject({ outputBytes: 2, outputTail: "ok" });
    expect(view.problems).toEqual([]);
    out.length = 0;
    await assistantCommand(["audit", "--json", "--since", "2026-12-20T10:01:30Z", "--dir", dir]);
    expect((JSON.parse(printed()) as { records: { command: string }[] }).records.map((r) => r.command)).toEqual(["cd /work/beta && bun test"]);
  });

  test("--from keeps the chat's own or a subagent's commands, and the text names the subagent", async () => {
    recordCommands();
    const journal = new ShellAuditJournal({ store: fileShellAuditStore(dir), onError: (m) => { throw new Error(m); }, now: () => new Date("2026-12-20T10:05:00.000Z") });
    journal.end(journal.start({ sessionId: "chat-1", turnId: "turn-3", subagent: { id: "sub:2", label: "fixer", mode: "general", spawnToolCallId: "call-5" },
      command: "bun run lint", cwd: "/work/alpha", mode: "trust", approval: { via: "mode" } }), { status: "exited", exitCode: 0, isError: false, output: "" });
    await assistantCommand(["audit", "--from", "fixer", "--dir", dir]);
    const text = printed();
    expect(text).toContain("  $ bun run lint");
    expect(text).toContain("  by subagent fixer (sub:2, general) from spawn_subagent call call-5 in turn turn-3");
    expect(text).not.toContain("git status");
    out.length = 0;
    await assistantCommand(["audit", "--json", "--from", "chat", "--dir", dir]);
    expect((JSON.parse(printed()) as { records: { command: string }[] }).records.map((r) => r.command))
      .toEqual(["cd /work/beta && bun test", "cd /work/alpha && git status"]);
    await assistantCommand(["audit", "--from", " ", "--dir", dir]);
    expect(err.join("\n")).toContain("--from takes chat, subagent, or a subagent's label or id");
    expect(process.exitCode).toBe(1);
  });

  test("an empty journal says so; a --since it cannot read is refused", async () => {
    await assistantCommand(["audit", "--dir", dir]);
    expect(printed()).toBe("No shell commands of the assistant chat are recorded.");
    await assistantCommand(["audit", "--since", "yesterday", "--dir", dir]);
    expect(err.join("\n")).toContain("--since takes an ISO date or time");
    expect(process.exitCode).toBe(1);
    await expect(assistantCommand(["audit", "--bogus"])).rejects.toThrow("Unknown option for `keryx assistant audit`: --bogus");
  });
});

describe("spend (the spend ledger, ADR-0006)", () => {
  const HOUR = 3_600_000;
  /** One call `hoursAgo` hours ago that cost `usd`, or that nobody can price. */
  function spent(hoursAgo: number, usd: number | undefined, over: Partial<SpendCall> = {}): void {
    recordSpend(
      { sessionId: "s1", projectRoot: "/work/alpha", surface: "acp", provider: "p", model: "m", ...over, usage: { inputTokens: 1200, outputTokens: 34, ...(usd === undefined ? {} : { cost: { amount: usd, currency: "USD" } }) } },
      { env: { KERYX_SPEND_LEDGER: "1" }, dataDir: dir, configDir: dir, now: () => new Date(Date.now() - hoursAgo * HOUR), onError: (message) => { throw new Error(message); } },
    );
  }
  const chat = { sessionId: "chat", projectRoot: "/home/me/.keryx/assistant", surface: "assistant-chat" } as const;

  test("--since 24h gives what readSpend gives for that window; an unpriced call is said, not $0", async () => {
    spent(30, 100, chat);
    spent(2, 0.5, chat);
    spent(1, undefined, chat);
    spent(1, 3);
    await assistantCommand(["spend", "--since", "24h", "--json", "--dir", dir], { env: { KERYX_SPEND_LEDGER: "1" } });
    const { recording, ...view } = JSON.parse(printed()) as SpendReport & { recording: boolean };
    expect(recording).toBe(true);
    expect(view.assistantTotal).toMatchObject({ calls: 2, usd: 0.5, unpricedCalls: 1 });
    // The daily digest asks the same reader for the same window.
    const read = await readSpend({ since: new Date(view.since), until: new Date(view.until) }, { dir });
    expect(view).toEqual(JSON.parse(JSON.stringify(read)));
    expect(Date.parse(view.until) - Date.parse(view.since)).toBe(24 * HOUR);

    out.length = 0;
    await assistantCommand(["spend", "--since", "24h", "--dir", dir], { env: { KERYX_SPEND_LEDGER: "1" } });
    const words = spendWords(read.assistantTotal);
    expect(words).toBe("$0.50 (2 calls, 1 of them unpriced: 1.2K in, 34 out tokens)");
    expect(printed()).toContain(`Assistant total: ${words}`);
    expect(printed()).toContain("your own sessions: $3.00 (1 call)");
    expect(printed()).not.toContain("the spend ledger is off");
  });

  test("the digest's spend line is the total `spend --since 24h` prints, and says when it is incomplete", async () => {
    const line = async (args: string[], start: string): Promise<string | undefined> => {
      out.length = 0;
      await assistantCommand([...args, "--dir", dir], { env: {} });
      return printed().split("\n").find((text) => text.startsWith(start))?.slice(start.length);
    };
    const both = async (): Promise<string> => {
      const total = await line(["spend", "--since", "24h"], "Assistant total: ");
      expect(await line(["digest"], "spend: ")).toBe(total as string);
      return total as string;
    };
    spent(30, 100, chat);
    spent(2, 0.5, chat);
    spent(1, undefined, chat);
    spent(1, 3);
    expect(await both()).toBe("$0.50 (2 calls, 1 of them unpriced: 1.2K in, 34 out tokens)");
    appendFileSync(path.join(spendDirPath(dir), `${localDay(new Date(Date.now() - HOUR))}.jsonl`), '{"v":1,"at":"20');
    expect(await both()).toBe("$0.50 (2 calls, 1 of them unpriced: 1.2K in, 34 out tokens), incomplete");
  });

  test("--by lists projects (the default), sessions or days", async () => {
    // A little ago: the window ends now, and leaves out a call made in this very millisecond.
    spent(0.0001, 1);
    spent(0.0001, 2, { sessionId: "s2", projectRoot: "/work/beta" });
    const run = async (...args: string[]): Promise<string> => {
      out.length = 0;
      await assistantCommand(["spend", "--days", "2", ...args, "--dir", dir], { env: { KERYX_SPEND_LEDGER: "0" } });
      return printed();
    };
    expect(await run()).toContain("  /work/beta: $2.00 (1 call)\n  /work/alpha: $1.00 (1 call)");
    expect(await run("--by", "session")).toContain("  s2 (your own sessions, /work/beta): $2.00 (1 call)");
    expect(await run("--by", "day")).toContain(`  ${localDay(new Date())}: $3.00 (2 calls)`);
    // Nothing is being recorded by this shell, and it says so.
    expect(printed()).toContain("the spend ledger is off in this shell");
  });

  test("a day file that cannot be read is named and is not $0", async () => {
    mkdirSync(path.join(spendDirPath(dir), `${localDay(new Date())}.jsonl`), { recursive: true });
    await assistantCommand(["spend", "--day", localDay(new Date()), "--dir", dir], { env: {} });
    expect(printed()).toContain("Assistant total: unknown");
    expect(printed()).toContain(`warning: spend/${localDay(new Date())}.jsonl could not be read`);
    expect(printed()).not.toContain("$0");
  });

  test("a window or grouping it cannot read is refused", async () => {
    for (const [args, said] of [
      [["--since", "yesterday"], "--since takes"],
      [["--day", "2026-02-30"], "--day takes a date"],
      [["--days", "0"], "--days takes a whole number from 1 to 90"],
      [["--by", "errand"], "--by takes project, session, day"],
      [["--day", "2026-12-20", "--days", "2"], "Give one of --since, --day and --days"],
    ] as const) {
      err.length = 0;
      process.exitCode = 0;
      await assistantCommand(["spend", ...args, "--dir", dir]);
      expect(err.join("\n")).toContain(said);
      expect(process.exitCode).toBe(1);
    }
    expect(out).toEqual([]);
    await expect(assistantCommand(["spend", "--bogus"])).rejects.toThrow("Unknown option for `keryx assistant spend`: --bogus");
  });

  test("the assistant process deletes day files past their time when it starts", async () => {
    spent(24 * (SPEND_KEEP_DAYS + 2), 1);
    spent(1, 2);
    expect(readdirSync(spendDirPath(dir))).toHaveLength(2);
    await assistantCommand(["run", "--dir", dir], { run: async () => ({ ok: true, ticks: 1 }), signalTarget: new EventEmitter() });
    expect(readdirSync(spendDirPath(dir))).toEqual([`${localDay(new Date(Date.now() - HOUR))}.jsonl`]);
  });
});

describe("projects (the address book, ADR-0005)", () => {
  function keryxProject(name: string): string {
    const folder = path.join(dir, "work", name);
    mkdirSync(path.join(folder, ".metaproject"), { recursive: true });
    writeFileSync(path.join(folder, ".metaproject", "index.md"), "# index\n");
    return folder;
  }

  test("with no book yet, it builds one, writes it and prints each project's @handle", async () => {
    const alpha = keryxProject("alpha");
    storeDesktopProjects(dir, [{ path: alpha, name: "Alpha" }, { path: path.join(dir, "work", "missing") }]);
    await assistantCommand(["projects", "--dir", dir]);
    expect(process.exitCode ?? 0).toBe(0);
    expect(existsSync(addressBookPath(dir))).toBe(true);
    const text = printed();
    expect(text).toContain("Address book: 1 project,");
    expect(text).toContain(`@alpha  ${alpha}  [desktop]`);
    expect(text).toContain("Left out: 1 folder");
  });

  test("--json prints the stored book; --refresh picks up a new project", async () => {
    const alpha = keryxProject("alpha");
    storeDesktopProjects(dir, [{ path: alpha }]);
    await assistantCommand(["projects", "--dir", dir, "--json"]);
    const first = JSON.parse(printed()) as { schemaVersion: number; projects: { handle: string; name: string; path: string; sources: string[] }[] };
    expect(first.schemaVersion).toBe(1);
    expect(first.projects).toEqual([{ handle: "alpha", name: "alpha", path: alpha, sources: ["desktop"] }]);

    const beta = keryxProject("beta");
    storeDesktopProjects(dir, [{ path: alpha }, { path: beta }]);
    out = [];
    await assistantCommand(["projects", "--dir", dir, "--json"]);
    expect((JSON.parse(printed()) as { projects: unknown[] }).projects).toHaveLength(1);
    out = [];
    await assistantCommand(["projects", "--dir", dir, "--json", "--refresh"]);
    expect((JSON.parse(printed()) as { projects: { handle: string }[] }).projects.map((entry) => entry.handle)).toEqual(["alpha", "beta"]);
  });

  test("a stored book it cannot use is refused with the way out", async () => {
    ensureAssistantDir(dir);
    writeFileSync(addressBookPath(dir), "{");
    await assistantCommand(["projects", "--dir", dir]);
    expect(process.exitCode).toBe(1);
    expect(err.join("\n")).toContain("--refresh");
  });

  test("an unknown flag is refused", async () => {
    await expect(assistantCommand(["projects", "--dir", dir, "--all"])).rejects.toThrow();
  });
});

describe("digest", () => {
  const setUp = async (): Promise<FakeBotApi> => {
    const bot = new FakeBotApi();
    await assistantCommand(["telegram", "set-chat", String(bot.chatId), "4242", "--dir", dir]);
    out.length = 0;
    return bot;
  };

  test("a day with nothing to report says only that; --now prints the digest anyway", async () => {
    await assistantCommand(["digest", "--dir", dir]);
    expect(printed()).toContain("Nothing to report for the last 24 hours");
    expect(printed()).not.toContain("Daily digest");
    out.length = 0;
    await assistantCommand(["digest", "--now", "--dir", dir]);
    expect(printed()).toContain("Daily digest");
    expect(printed()).toContain("spend: $0.00 (no calls)");
  });

  test("it prints what waits and sends nothing without --send", async () => {
    const bot = await setUp();
    submitRequest(request("r1"), dir);
    await assistantCommand(["digest", "--dir", dir], { bot });
    await assistantCommand(["digest", "--now", "--dir", dir], { bot });
    expect(printed()).toContain("Waiting on you (1)");
    expect(bot.calls).toEqual([]);
  });

  test("--send posts what it printed to the assistant's topic, and does not count as the day's digest", async () => {
    const bot = await setUp();
    submitRequest(request("r1"), dir);
    await assistantCommand(["digest", "--send", "--dir", dir], { bot });
    expect(bot.sent.map((message) => message.text)).toEqual([out[0] as string]);
    expect(bot.topics()).toHaveLength(1);
    expect(existsSync(digestStatePath(dir))).toBe(false);
  });

  test("--send without a Telegram setup, or refused by it, fails and says so", async () => {
    await assistantCommand(["digest", "--now", "--send", "--dir", dir]);
    expect(err.join("\n")).toContain("Not sent");
    expect(process.exitCode).toBe(1);
    process.exitCode = 0;
    const bot = await setUp();
    bot.setDown(true);
    await assistantCommand(["digest", "--now", "--send", "--dir", dir], { bot });
    expect(process.exitCode).toBe(1);
    expect(printed()).not.toContain("Sent to");
  });

  test("an unknown flag or a word is refused", async () => {
    await expect(assistantCommand(["digest", "--all", "--dir", dir])).rejects.toThrow();
    await assistantCommand(["digest", "now", "--dir", dir]);
    expect(process.exitCode).toBe(1);
  });
});

describe("autostart", () => {
  const host = (dir: string, code = 0) => ({
    platform: "darwin",
    uid: 501,
    launchAgentsDir: path.join(dir, "agents"),
    invocation: { execPath: process.execPath },
    run: async () => ({ code, stdout: "", stderr: "" }),
  });

  test("status says off without a unit, and a wrong verb changes nothing", async () => {
    const base = mkdtempSync(path.join(tmpdir(), "keryx-autostart-cmd-"));
    try {
      await assistantCommand(["autostart", "status"], { scheduleHost: host(base) });
      expect(printed()).toContain("Autostart is off");
      await assistantCommand(["autostart", "off"], { scheduleHost: host(base) });
      expect(printed()).toContain("Autostart is already off.");
      await assistantCommand(["autostart", "yes"], { scheduleHost: host(base) });
      expect(process.exitCode).toBe(1);
      expect(existsSync(path.join(base, "agents"))).toBe(false);
    } finally {
      process.exitCode = 0;
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe("assistant preferences (ADR-0006)", () => {
  const env = () => ({ KERYX_HOME: path.join(dir, "home"), KERYX_ASSISTANT_PREFERENCES: "0" });
  const run = (...args: string[]) => assistantCommand(["preferences", ...args, "--dir", dir], { env: env() });
  async function save(text: string): Promise<string> {
    const saved = await savePreference({ id: newPreferenceId(), text, why: "said so", confirmation: { requestId: "req-1", where: "telegram" } }, { dir, env: env() });
    if (!saved.ok) throw new Error(saved.error);
    return saved.value.id;
  }

  test("list shows each preference with its source, for a person and for a program", async () => {
    await run("list");
    expect(out.join("\n")).toContain("No preferences are saved.");
    const id = await save("Use bun.");
    out.length = 0;
    await run("list");
    expect(out.join("\n")).toContain(`${id}  Use bun.`);
    expect(out.join("\n")).toContain("on telegram (card req-1)");
    expect(out.join("\n")).toContain("KERYX_ASSISTANT_PREFERENCES turns them off");
    out.length = 0;
    await run("list", "--json");
    expect(JSON.parse(out.join("\n"))).toMatchObject({ enabled: false, preferences: [{ id, text: "Use bun.", source: { confirmedBy: "owner", card: "req-1", where: "telegram" } }], unused: [] });
  });

  test("remove takes one out of use and refuses an unknown id", async () => {
    const id = await save("Use bun.");
    await run("remove", id);
    expect(out.join("\n")).toContain(`Removed ${id}.`);
    out.length = 0;
    await run("list", "--json");
    expect(JSON.parse(out.join("\n"))).toMatchObject({ preferences: [] });
    expect(process.exitCode ?? 0).toBe(0);
    await run("remove", id);
    expect(err.join("\n")).toContain("Nothing was removed");
    expect(process.exitCode).toBe(1);
  });

  test("there is no verb that saves one", async () => {
    await run("save", "Use bun.");
    expect(err.join("\n")).toContain("Usage: keryx assistant preferences list");
  });
});

describe("assistant errands (ADR-0006)", () => {
  const run = (args: string[], options: { on?: boolean; terminal?: boolean } = {}) =>
    assistantCommand(["errands", ...args, "--dir", dir], { env: { KERYX_ASSISTANT_ERRANDS: options.on === false ? "0" : "1", KERYX_ASSISTANT_LIMITS: "0", KERYX_SPEND_LEDGER: "0" }, isTerminal: options.terminal ?? true });

  test("the owner starts one, reads it and cancels it once", async () => {
    await run(["start", "Release notes", "Write the notes for 1.2"]);
    const id = /e-\d{8}-[a-p]{4}/.exec(out.join("\n"))?.[0] ?? "";
    expect(readErrands(dir).errands).toMatchObject([{ id, name: "Release notes", goal: "Write the notes for 1.2", state: "active", createdFrom: { surface: "cli" } }]);
    out.length = 0;
    await run([]);
    expect(out.join("\n")).toContain(`${id}  active  Release notes`);
    out.length = 0;
    await run(["cancel", id, "--reason", "not needed"]);
    await run(["show", id, "--json"]);
    expect(JSON.parse(out.at(-1) ?? "")).toMatchObject({ id, state: "cancelled", end: { by: "owner", summary: "Cancelled by you on the command line. not needed" }, report: "pending", spend: "not tracked" });
    await run(["cancel", id]);
    expect(err.join("\n")).toContain("was already cancelled");
    expect(process.exitCode).toBe(1);
  });

  test("the owner limits one, reads the limit, and lets a paused one go on; an agent without a terminal does not", async () => {
    const env = { KERYX_ASSISTANT_ERRANDS: "1", KERYX_ASSISTANT_LIMITS: "1", KERYX_SPEND_LEDGER: "1" };
    const limited = (args: string[], isTerminal = true) => assistantCommand(["errands", ...args, "--dir", dir], { env, isTerminal });
    await assistantCommand(["limits", "set", "--per-errand", "2", "--dir", dir], { env });
    await limited(["start", "Notes", "Write them"]);
    await limited(["start", "Docs", "Write those", "--limit", "7.5"]);
    expect(readErrands(dir).errands.map((errand) => errand.limitUsd).sort()).toEqual([2, 7.5]);
    expect(out.join("\n")).toContain("spend limit: $7.50");
    const id = readErrands(dir).errands.find((errand) => errand.limitUsd === 2)?.id ?? "";
    const one = () => readErrands(dir).errands.find((errand) => errand.id === id);
    pauseErrand(id, "its limit of $2.00 is reached ($2.10 spent)", { dir });
    out.length = 0;
    await limited([]);
    expect(out.join("\n")).toContain("paused: its limit of $2.00 is reached ($2.10 spent)");
    await limited(["limit", id, "4"], false);
    for (const bad of ["0", "-1", "lots", "1e9"]) await limited(["limit", id, bad]);
    expect(one()).toMatchObject({ state: "paused", limitUsd: 2 });
    await limited(["limit", id, "4"]);
    expect(one()).toMatchObject({ state: "active", limitUsd: 4 });
    expect(out.join("\n")).toContain("its spend limit is $4.00. Spent so far: $0.00 (no calls).");
    expect(out.join("\n")).toContain("It is no longer paused. Tell the assistant chat to go on with it.");
    // Limits switched off while it was paused: the way out is still there.
    pauseErrand(id, "its limit is reached", { dir });
    await run(["limit", id, "none"]);
    expect(one()).toMatchObject({ state: "active" });
    expect(one()).not.toHaveProperty("limitUsd");
    const before = readErrands(dir).errands.length;
    await run(["start", "More", "Write more", "--limit", "5"]);
    expect(readErrands(dir).errands).toHaveLength(before);
    expect(err.join("\n")).toContain("KERYX_ASSISTANT_LIMITS");
  });

  test("without a terminal or the flag nothing starts, and no file is written", async () => {
    await run(["start", "Release notes", "Write them"], { terminal: false });
    await run(["start", "Release notes", "Write them"], { on: false });
    expect(err.join("\n")).toContain("runs only at a terminal");
    expect(err.join("\n")).toContain("KERYX_ASSISTANT_ERRANDS turns them off");
    expect(existsSync(path.join(dir, "assistant", "errands"))).toBe(false);
  });

  test("a damaged errand file is named in the list", async () => {
    mkdirSync(path.join(dir, "assistant", "errands"), { recursive: true });
    writeFileSync(path.join(dir, "assistant", "errands", "e-20261222-abcd.json"), "{");
    await run(["list"]);
    expect(err.join("\n")).toContain("errands/e-20261222-abcd.json is damaged");
  });
});
