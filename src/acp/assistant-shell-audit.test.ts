// The assistant chat's `shell_exec` in the shell audit journal (assistant v2 P4, AV-4.3, ADR-0003), on the wire:
//
//   - trust: a command the mode lets run is one record, approved by the mode, with its exit code;
//   - ask: a command answered on a Desktop card is one record linked to the request registry record (where, decision);
//   - a refused card is one record ending `refused`; a command left running names its task;
//   - a project session (the `shell` profile) writes nothing; a journal that cannot be written never fails the command.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileRequestStore, RequestRegistry } from "../assistant/request-registry";
import type { SessionFeedDeps } from "../assistant/session-feed";
import { fileShellAuditStore, memoryShellAuditStore, readShellAudit, type ShellAuditStore } from "../assistant/shell-audit";
import { ACP_PERMISSION_OPTION_IDS } from "./permission";
import { callsOf, driveTurn, removeFixtureFiles, shellHarness, textRound, toolRound, type Round } from "./shell-profile.test-helpers";

const TIMEOUT_MS = 60_000;
const NO_FEED: SessionFeedDeps = { remote: () => [], leases: () => [], presence: () => [] };

const cleanup: string[] = [];
afterEach(() => {
  removeFixtureFiles();
  for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-shell-audit-acp-")));
  cleanup.push(dir);
  return dir;
}

function chat(rounds: readonly Round[], options: { registry?: boolean; store?: ShellAuditStore } = {}) {
  const base = tempDir();
  const configDir = path.join(base, "config");
  mkdirSync(configDir);
  const assistantDir = path.join(base, "assistant-home");
  const workspace = path.join(base, "ws", "assistant");
  const h = shellHarness({
    rounds,
    serverOptions: {
      profile: "assistant",
      assistantWorkspace: workspace,
      shellConfigDir: configDir,
      assistantSessionFeed: NO_FEED,
      ...(options.store !== undefined ? { shellAuditStoreTestOnly: options.store } : {}),
      assistant: {
        env: { KERYX_REQUEST_REGISTRY: options.registry === false ? "0" : "1" },
        dir: assistantDir,
        relayAvailable: () => false,
        followUpGraceMs: 0,
      },
    },
  });
  return { h, assistantDir, workspace };
}

async function setMode(h: ReturnType<typeof shellHarness>, sessionId: string, modeId: string): Promise<void> {
  const id = h.request("session/set_mode", { sessionId, modeId });
  await h.waitFor((f) => f.id === id);
}

const audit = (dir: string) => readShellAudit(fileShellAuditStore(dir));

describe("the assistant chat's shell_exec is audited", () => {
  test("trust: a command the mode lets run is one record, approved by the mode, with its exit code and folder", async () => {
    const { h, assistantDir, workspace } = chat([toolRound("x1", "shell_exec", { command: "touch ran-in-trust && echo made" }), textRound("done")]);
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      await setMode(h, sessionId, "trust");
      const { reply, asks } = await driveTurn(h, sessionId, "go");
      expect(reply.result).toEqual({ stopReason: "end_turn" });
      expect(asks).toHaveLength(0);
      expect(existsSync(path.join(workspace, "ran-in-trust"))).toBe(true);
      const { records, problems } = audit(assistantDir);
      expect(problems).toEqual([]);
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({
        sessionId,
        pid: process.pid,
        command: "touch ran-in-trust && echo made",
        cwd: workspace,
        project: workspace,
        mode: "trust",
        approval: { via: "mode" },
        end: { status: "exited", exitCode: 0, isError: false, outputTail: "made", outputBytes: 5 },
      });
      expect(Date.parse(records[0]!.end!.endedAt)).toBeGreaterThanOrEqual(Date.parse(records[0]!.startedAt));
    } finally {
      await h.end();
    }
  }, TIMEOUT_MS);

  test("ask: a command allowed on a Desktop card links the registry record, where and the decision", async () => {
    const { h, assistantDir } = chat([toolRound("x1", "shell_exec", { command: "exit 3" }), textRound("done")]);
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      const { asks } = await driveTurn(h, sessionId, "go");
      expect(asks).toHaveLength(1);
      const [card] = RequestRegistry.load(fileRequestStore(assistantDir)).registry.list();
      expect(card).toMatchObject({ kind: "permission", state: "answered", source: { clientRequestId: asks[0]!.id } });
      const { records } = audit(assistantDir);
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({
        command: "exit 3",
        mode: "ask",
        approval: { via: "card", requestId: asks[0]!.id, recordId: card!.id, by: "owner", where: "desktop", decision: "allow" },
        end: { status: "exited", exitCode: 3, isError: true },
      });
    } finally {
      await h.end();
    }
  }, TIMEOUT_MS);

  test("ask: a card the owner rejects is one record ending refused, and the command did not run", async () => {
    const { h, assistantDir, workspace } = chat([toolRound("x1", "shell_exec", { command: "touch never" }), textRound("done")]);
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      const { asks } = await driveTurn(h, sessionId, "go", () => ACP_PERMISSION_OPTION_IDS.rejectOnce);
      expect(asks).toHaveLength(1);
      expect(existsSync(path.join(workspace, "never"))).toBe(false);
      const { records } = audit(assistantDir);
      expect(records).toHaveLength(1);
      expect(records[0]).toMatchObject({
        approval: { via: "card", requestId: asks[0]!.id, where: "desktop", decision: "deny" },
        end: { status: "refused", isError: true, outputBytes: 0 },
      });
    } finally {
      await h.end();
    }
  }, TIMEOUT_MS);

  test("registry off: the card is still linked by its client request id", async () => {
    const { h, assistantDir } = chat([toolRound("x1", "shell_exec", { command: "true" }), textRound("done")], { registry: false });
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      const { asks } = await driveTurn(h, sessionId, "go");
      const [record] = audit(assistantDir).records;
      expect(record?.approval).toEqual({ via: "card", requestId: asks[0]!.id as string });
      expect(record?.end).toMatchObject({ status: "exited", exitCode: 0 });
    } finally {
      await h.end();
    }
  }, TIMEOUT_MS);

  test("a command started in the background is recorded as left running, with its task id", async () => {
    const { h, assistantDir } = chat([toolRound("x1", "shell_exec", { command: "sleep 0.2", background: true }), textRound("done")]);
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      await setMode(h, sessionId, "trust");
      await driveTurn(h, sessionId, "go");
      const [record] = audit(assistantDir).records;
      expect(record?.end?.status).toBe("running");
      expect(typeof record?.end?.taskId).toBe("string");
      expect(String(callsOf(h.frames, "shell_exec").updates.at(-1)?.rawOutput)).toContain(record!.end!.taskId!);
    } finally {
      await h.end();
    }
  }, TIMEOUT_MS);

  test("a journal that cannot be written is logged and the command still runs", async () => {
    const broken: ShellAuditStore = { load: () => ({ lines: [] }), append: () => { throw new Error("EROFS: read-only file system"); } };
    const { h, workspace } = chat([toolRound("x1", "shell_exec", { command: "touch still-ran" }), textRound("done")], { store: broken });
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      await setMode(h, sessionId, "trust");
      const { reply } = await driveTurn(h, sessionId, "go");
      expect(reply.result).toEqual({ stopReason: "end_turn" });
      expect(existsSync(path.join(workspace, "still-ran"))).toBe(true);
      expect(callsOf(h.frames, "shell_exec").updates.at(-1)?.status).toBe("completed");
      expect(h.stderr.some((line) => line.includes("shell audit: the journal write failed (EROFS: read-only file system)"))).toBe(true);
    } finally {
      await h.end();
    }
  }, TIMEOUT_MS);
});

describe("a project session is not audited", () => {
  test("the shell profile's shell_exec writes no record", async () => {
    const store = memoryShellAuditStore();
    const h = shellHarness({
      storedMode: "trust",
      rounds: [toolRound("x1", "shell_exec", { command: "touch project-run" }), textRound("done")],
      serverOptions: { shellAuditStoreTestOnly: store },
    });
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      await driveTurn(h, sessionId, "go");
      expect(existsSync(path.join(h.projectDir, "project-run"))).toBe(true);
      expect(store.lines).toEqual([]);
    } finally {
      await h.end();
    }
  }, TIMEOUT_MS);
});
