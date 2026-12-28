// The list of project sessions the assistant created, over real session files.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { NormalizedMessage } from "../harness/provider/types";
import { markSessionTurnOpen } from "../lib/session-turn-mark";
import { setSessionFlags } from "../session/organize";
import { createSession, persistHistory, renameSession, type SessionHandle } from "../session/store";
import { submitRequest } from "./broker";
import {
  carryOverCreatedSessions, CREATED_SESSIONS_MAX, CREATED_SESSIONS_SHOWN_MAX, listCreatedSessions, readCreatedSessions, rememberCreatedSession,
} from "./created-sessions";
import { buildStatusView, renderStatusText } from "./display";
import { rememberDrivenSession } from "./driven-sessions";
import { assistantDirPath, ensureAssistantDir } from "./paths";

let base: string;
let dir: string;
let dataDir: string;
let alpha: string;
let beta: string;
const file = (): string => path.join(assistantDirPath(dir), "created-sessions.json");

beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-created-")));
  dir = path.join(base, "assistant");
  dataDir = path.join(base, "data");
  alpha = path.join(base, "alpha");
  beta = path.join(base, "beta");
  for (const project of [alpha, beta]) mkdirSync(path.join(project, ".metaproject"), { recursive: true });
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const session = (cwd: string, messages: readonly NormalizedMessage[] = []): SessionHandle => {
  const handle = createSession({ cwd, dataDir });
  return messages.length === 0 ? handle : persistHistory(handle, [...messages]);
};
const send = (handle: SessionHandle, project: string, text = "fix the login page", newSession = true, sentAt = new Date()): void =>
  rememberCreatedSession(dir, { sessionId: handle.summary.id, project, text, sentAt, newSession }, dataDir);
const list = () => listCreatedSessions(dir, dataDir);

describe("rememberCreatedSession", () => {
  test("a session asked for as new is kept once, with the task that opened it, in an owner-only file", () => {
    const handle = session(alpha);
    send(handle, alpha, "fix the login page");
    send(handle, alpha, "and now the logout");
    expect(readCreatedSessions(dir)).toMatchObject([{ sessionId: handle.summary.id, project: alpha, task: "fix the login page" }]);
    if (process.platform !== "win32") expect(statSync(file()).mode & 0o777).toBe(0o600);
  });

  test("without the ask, only a session that began after the send counts", () => {
    const old = session(alpha);
    send(old, alpha, "go on", false, new Date(Date.now() + 5_000));
    expect(existsSync(file())).toBe(false);
    const opened = session(beta);
    send(opened, beta, "start", false, new Date(Date.now() - 5_000));
    expect(readCreatedSessions(dir).map((r) => r.sessionId)).toEqual([opened.summary.id]);
  });

  test("a secret in the text is not stored", () => {
    const secret = `ghp_${"a1B2".repeat(9)}`;
    send(session(alpha), alpha, `use ${secret} to push`);
    expect(readFileSync(file(), "utf8")).not.toContain(secret);
  });

  test("the oldest records leave first, and a damaged file reads as none", () => {
    ensureAssistantDir(dir);
    const records = Array.from({ length: CREATED_SESSIONS_MAX }, (_, n) => ({ sessionId: `s${n}`, project: alpha, task: "t", createdAt: new Date(n).toISOString() }));
    writeFileSync(file(), JSON.stringify({ version: 1, records: [...records, { sessionId: "../x", project: alpha, task: "t", createdAt: records[0]!.createdAt }] }));
    const handle = session(alpha);
    send(handle, alpha);
    const kept = readCreatedSessions(dir);
    expect(kept).toHaveLength(CREATED_SESSIONS_MAX);
    expect([kept[0]?.sessionId, kept.at(-1)?.sessionId]).toEqual(["s1", handle.summary.id]);
    writeFileSync(file(), "{");
    expect(readCreatedSessions(dir)).toEqual([]);
  });
});

describe("listCreatedSessions", () => {
  test("rows of every project, the last active first, named by the task until the session has a title", async () => {
    const first = session(alpha);
    send(first, alpha, "fix the login page");
    await Bun.sleep(5);
    const second = session(beta);
    send(second, beta, "write docs");
    expect(list().map(({ project, name, state }) => ({ project, name, state }))).toEqual([
      { project: beta, name: "write docs", state: "idle" },
      { project: alpha, name: "fix the login page", state: "idle" },
    ]);
    await Bun.sleep(5);
    renameSession(first, "Login page");
    expect(list().find((row) => row.project === alpha)?.name).toBe("Login page");
  });

  test("a running turn is working, and a waiting request wins over it", () => {
    const handle = session(alpha);
    send(handle, alpha);
    markSessionTurnOpen(handle.dir);
    expect(list()[0]?.state).toBe("working");
    const answer = submitRequest({
      id: "r-1", sessionId: handle.summary.id, project: alpha, class: "read-only-tool", kind: "permission", tool: "Read",
      args: { path: "src/a.ts" }, reason: "read a file", raisedAt: new Date().toISOString(), sessionStateRef: "turn-1",
    }, dir);
    expect(answer).toMatchObject({ ok: true });
    expect(list()[0]?.state).toBe("waiting");
  });

  test("an archived or deleted session, and one of a missing project, are left out", () => {
    const [archived, deleted, gone] = [session(alpha), session(alpha), session(beta)];
    send(archived, alpha);
    send(deleted, alpha);
    send(gone, beta);
    setSessionFlags(alpha, archived.summary.id, { archived: true }, dataDir);
    rmSync(deleted.dir, { recursive: true });
    rmSync(beta, { recursive: true });
    rmSync(path.dirname(gone.dir), { recursive: true });
    expect(list()).toEqual([]);
  });

  test("the list is bounded, and the status carries it", async () => {
    for (let n = 0; n < CREATED_SESSIONS_SHOWN_MAX + 2; n += 1) send(session(alpha), alpha, `task ${n}`);
    expect(list()).toHaveLength(CREATED_SESSIONS_SHOWN_MAX);
    const view = await buildStatusView(dir, { dataDir });
    expect(view.createdSessions).toHaveLength(CREATED_SESSIONS_SHOWN_MAX);
    expect(view.createdSessions[0]).toMatchObject({ projectPath: alpha, state: "idle" });
    expect(renderStatusText(view)).toContain(`Created by the assistant: ${CREATED_SESSIONS_SHOWN_MAX}`);
  });
});

describe("carryOverCreatedSessions", () => {
  test("takes the driven sessions the assistant began, once", () => {
    const begun = session(alpha, [{ role: "user", content: "build it", source: "assistant", ts: "2026-12-01T00:00:00.000Z" } as NormalizedMessage]);
    const own = session(alpha, [{ role: "user", content: "mine", ts: "2026-12-01T00:00:00.000Z" } as NormalizedMessage]);
    for (const handle of [begun, own]) rememberDrivenSession(dir, { sessionId: handle.summary.id, project: alpha });
    carryOverCreatedSessions(dir, dataDir);
    expect(readCreatedSessions(dir)).toEqual([{ sessionId: begun.summary.id, project: alpha, task: "build it", createdAt: "2026-12-01T00:00:00.000Z" }]);
    const later = session(beta, [{ role: "user", content: "later", source: "assistant", ts: "2026-12-02T00:00:00.000Z" } as NormalizedMessage]);
    rememberDrivenSession(dir, { sessionId: later.summary.id, project: beta });
    carryOverCreatedSessions(dir, dataDir);
    expect(readCreatedSessions(dir)).toHaveLength(1);
  });
});
