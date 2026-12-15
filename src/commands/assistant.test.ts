// `keryx assistant` (flow 540, task T8): the verbs, the JSON shapes both surfaces render, the revoke
// path, the usage errors, and the promise that no token is ever printed.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { readFileSync, rmSync, statSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { submitRequest } from "../assistant/broker";
import { buildPendingView, buildStatusView, type AssistantStatusView, type PendingView } from "../assistant/display";
import { journalOperatorAnswer, listDecisions } from "../assistant/journal";
import { assistantBotTokenPath, assistantConfigPath } from "../assistant/paths";
import type { RunAssistantOptions, RunAssistantResult } from "../assistant/process";
import type { AssistantRequest } from "../assistant/types";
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

const STATUS_KEYS = ["pending", "pid", "running", "sessions", "sourcesCovered", "telegram"];
const PENDING_KEYS = ["class", "id", "kind", "project", "raisedAt", "sessionId", "status", "tool"];

describe("help and usage errors", () => {
  test("no argument prints the help, names every verb and offers no reset-breaker", async () => {
    await assistantCommand([]);
    const text = printed();
    for (const verb of ["start", "stop", "status", "pending", "revoke", "telegram set-token", "telegram set-chat"]) {
      expect(text).toContain(`keryx assistant ${verb}`);
    }
    expect(text).not.toContain("reset-breaker");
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

describe("status", () => {
  test("--json prints exactly the AssistantStatusView keys and equals the builder", async () => {
    submitRequest(request("r1"), dir);
    await assistantCommand(["status", "--json", "--dir", dir]);
    const view = JSON.parse(printed()) as AssistantStatusView;
    expect(Object.keys(view).sort()).toEqual(STATUS_KEYS);
    expect(view.running).toBe(false);
    expect(view.pid).toBeNull();
    expect(view.telegram).toBe("not-configured");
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
    expect(printed()).toContain("Pending requests: 1");
    expect(printed()).toContain("r1");
  });
});

describe("pending", () => {
  test("--json prints the PendingView array, oldest first, with no arguments", async () => {
    submitRequest(request("r2", { raisedAt: "2026-12-14T10:05:00.000Z" }), dir);
    submitRequest(request("r1"), dir);
    await assistantCommand(["pending", "--json", "--dir", dir]);
    const rows = JSON.parse(printed()) as PendingView[];
    expect(rows.map((row) => row.id)).toEqual(["r1", "r2"]);
    expect(rows.every((row) => Object.keys(row).sort().join() === PENDING_KEYS.join())).toBe(true);
    expect(rows.every((row) => row.status === "pending")).toBe(true);
    expect(printed()).not.toContain("src/a.ts");
    expect(rows).toEqual(JSON.parse(JSON.stringify(buildPendingView(dir))) as PendingView[]);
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
    expect(printed()).not.toContain(FAKE_TOKEN);
    expect(printed()).not.toContain("4242");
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
