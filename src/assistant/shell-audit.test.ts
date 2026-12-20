// The assistant chat's shell audit journal (assistant v2 P4, AV-4.3, ADR-0003): two lines per command, owner-only,
// replayed tolerantly, nothing secret stored, listed newest first with filters.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { assistantShellAuditJournalPath } from "./paths";
import {
  auditCommand,
  auditOutputTail,
  fileShellAuditStore,
  listShellAudit,
  memoryShellAuditStore,
  parseSince,
  projectOfCommand,
  readShellAudit,
  renderShellAuditText,
  SHELL_AUDIT_COMMAND_MAX_CHARS,
  SHELL_AUDIT_TAIL_MAX_CHARS,
  ShellAuditJournal,
  type ShellAuditStore,
} from "./shell-audit";

const TOKEN = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
const cleanup: string[] = [];
afterEach(() => {
  for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-shell-audit-")));
  cleanup.push(dir);
  return dir;
}

/** A clock that moves one second per reading, from a fixed start. */
function clock(start = Date.parse("2026-12-20T10:00:00.000Z")): () => Date {
  let t = start;
  return () => new Date((t += 1000));
}

function journalOn(store: ShellAuditStore, errors: string[] = [], now = clock()): ShellAuditJournal {
  let n = 0;
  return new ShellAuditJournal({ store, onError: (m) => errors.push(m), now, newId: () => `a${++n}`, pid: 4242 });
}

describe("writing and reading", () => {
  test("a start and an end line make one record, with the command, folder, mode, approval and result", () => {
    const store = memoryShellAuditStore();
    const journal = journalOn(store);
    const id = journal.start({ sessionId: "s1", command: "git status", cwd: "/ws", mode: "trust", approval: { via: "mode" } });
    journal.end(id, { status: "exited", exitCode: 0, isError: false, output: "clean\n", outputBytes: 6 });
    expect(store.lines).toHaveLength(2);
    expect(JSON.parse(store.lines[0]!)).toMatchObject({ v: 1, type: "start", record: { id: "a1" } });
    expect(JSON.parse(store.lines[1]!)).toMatchObject({ v: 1, type: "end", id: "a1" });
    const { records, problems } = readShellAudit(store);
    expect(problems).toEqual([]);
    expect(records).toEqual([
      {
        id: "a1", sessionId: "s1", pid: 4242, command: "git status", cwd: "/ws", project: "/ws", mode: "trust",
        approval: { via: "mode" }, startedAt: "2026-12-20T10:00:01.000Z",
        end: { endedAt: "2026-12-20T10:00:02.000Z", status: "exited", isError: false, exitCode: 0, outputBytes: 6, outputTail: "clean\n", outputTruncated: false },
      },
    ]);
  });

  test("the real file is owner-only under <config>/assistant/journal/shell-audit.jsonl", () => {
    const dir = tempDir();
    const journal = journalOn(fileShellAuditStore(dir));
    journal.end(journal.start({ sessionId: "s1", command: "ls", cwd: "/ws", mode: "ask", approval: { via: "card", requestId: "acp-agent-1" } }), { status: "exited", exitCode: 0, isError: false, output: "" });
    const file = assistantShellAuditJournalPath(dir);
    expect(file).toBe(path.join(dir, "assistant", "journal", "shell-audit.jsonl"));
    if (process.platform !== "win32") {
      expect(statSync(file).mode & 0o777).toBe(0o600);
      expect(statSync(path.dirname(file)).mode & 0o777).toBe(0o700);
    }
    expect(readShellAudit(fileShellAuditStore(dir)).records).toHaveLength(1);
  });

  test("no journal yet reads as no records and no problem", () => {
    expect(readShellAudit(fileShellAuditStore(tempDir()))).toEqual({ records: [], problems: [] });
  });

  test("a torn last line, a foreign line and an end of an unknown start are skipped and counted; the first end wins", () => {
    const dir = tempDir();
    const store = fileShellAuditStore(dir);
    const journal = journalOn(store);
    const id = journal.start({ sessionId: "s1", command: "echo one", cwd: "/ws", mode: "auto", approval: { via: "mode" } });
    journal.end(id, { status: "exited", exitCode: 0, isError: false, output: "one" });
    journal.end(id, { status: "exited", exitCode: 9, isError: true, output: "again" });
    journal.end("ghost", { status: "exited", exitCode: 0, isError: false, output: "" });
    const file = assistantShellAuditJournalPath(dir);
    writeFileSync(file, `${readFileSync(file, "utf8")}{"v":2,"type":"start"}\n{"v":1,"type":"start","record":{"id":"torn"`);
    const { records, problems } = readShellAudit(store);
    expect(records).toHaveLength(1);
    expect(records[0]?.end?.exitCode).toBe(0);
    expect(problems).toEqual(["3 line(s) of the shell audit journal could not be read and were skipped"]);
  });

  test("a start with no end is listed without one", () => {
    const store = memoryShellAuditStore();
    journalOn(store).start({ sessionId: "s1", command: "sleep 100", cwd: "/ws", mode: "trust", approval: { via: "mode" } });
    const [record] = readShellAudit(store).records;
    expect(record?.end).toBeUndefined();
    expect(renderShellAuditText([record!])).toContain("no end recorded");
  });

  test("a failing write is reported and never thrown: the command is not the journal's to fail", () => {
    const errors: string[] = [];
    const broken: ShellAuditStore = { load: () => ({ lines: [] }), append: () => { throw new Error("EACCES: permission denied"); } };
    const journal = journalOn(broken, errors);
    const id = journal.start({ sessionId: "s1", command: "ls", cwd: "/ws", mode: "trust", approval: { via: "mode" } });
    expect(() => journal.end(id, { status: "exited", exitCode: 0, isError: false, output: "" })).not.toThrow();
    expect(id).toBe("a1");
    expect(errors).toHaveLength(2);
    expect(errors[0]).toContain("the journal write failed (EACCES: permission denied); the command was not affected");
  });
});

describe("nothing secret, nothing unbounded", () => {
  test("the command is redacted before it is stored, and clipped", () => {
    const store = memoryShellAuditStore();
    journalOn(store).start({ sessionId: "s1", command: `GITHUB_TOKEN=${TOKEN} gh pr list`, cwd: "/ws", mode: "trust", approval: { via: "mode" } });
    expect(store.lines.join("\n")).not.toContain(TOKEN);
    expect(readShellAudit(store).records[0]?.command).toBe("GITHUB_TOKEN=[REDACTED:secret] gh pr list");
    const long = auditCommand(`echo ${"x".repeat(SHELL_AUDIT_COMMAND_MAX_CHARS + 50)}`);
    expect(long.truncated).toBe(true);
    expect(long.command.length).toBe(SHELL_AUDIT_COMMAND_MAX_CHARS + 1);
  });

  test("the output is a redacted, bounded tail with the byte count of the whole", () => {
    const store = memoryShellAuditStore();
    const journal = journalOn(store);
    const output = `${"line of build output\n".repeat(2_000)}token: ${TOKEN}\ndone\n`;
    journal.end(journal.start({ sessionId: "s1", command: "bun run build", cwd: "/ws", mode: "trust", approval: { via: "mode" } }), { status: "exited", exitCode: 0, isError: false, output });
    expect(store.lines.join("\n")).not.toContain(TOKEN);
    const end = readShellAudit(store).records[0]?.end;
    expect(end?.outputBytes).toBe(Buffer.byteLength(output));
    expect(end?.outputTruncated).toBe(true);
    expect(end?.outputTail.length).toBeLessThanOrEqual(SHELL_AUDIT_TAIL_MAX_CHARS);
    expect(end?.outputTail.endsWith("token: [REDACTED:secret]\ndone\n")).toBe(true);
  });

  test("a short output is kept whole, and a secret cut by the window is still redacted near the kept tail", () => {
    expect(auditOutputTail("ok")).toEqual({ tail: "ok", truncated: false });
    const tail = auditOutputTail(`${TOKEN}${"y".repeat(SHELL_AUDIT_TAIL_MAX_CHARS - 10)}`);
    expect(tail.tail).not.toContain("ghp_");
  });
});

describe("listing", () => {
  function sample(): ReturnType<typeof readShellAudit>["records"] {
    const store = memoryShellAuditStore();
    const journal = journalOn(store, [], clock(Date.parse("2026-12-18T00:00:00.000Z")));
    const run = (command: string, approval = { via: "mode" as const }) => journal.end(journal.start({ sessionId: "s1", command, cwd: "/home/me/.keryx/assistant", mode: "trust", approval }), { status: "exited", exitCode: 0, isError: false, output: "" });
    run("cd /work/alpha && git status");
    run("cd /work/beta && bun test");
    run("ls");
    return readShellAudit(store).records;
  }

  test("newest first; --since drops older ones; --project by folder or by name", () => {
    const records = sample();
    expect(listShellAudit(records).map((r) => r.command)).toEqual(["ls", "cd /work/beta && bun test", "cd /work/alpha && git status"]);
    expect(listShellAudit(records, { since: new Date("2026-12-18T00:00:03.000Z") }).map((r) => r.command)).toEqual(["ls", "cd /work/beta && bun test"]);
    expect(listShellAudit(records, { project: "/work/alpha" }).map((r) => r.command)).toEqual(["cd /work/alpha && git status"]);
    expect(listShellAudit(records, { project: "/work" }).map((r) => r.command)).toEqual(["cd /work/beta && bun test", "cd /work/alpha && git status"]);
    expect(listShellAudit(records, { project: "beta" }).map((r) => r.command)).toEqual(["cd /work/beta && bun test"]);
    expect(listShellAudit(records, { project: "/work/alph" })).toEqual([]);
    expect(listShellAudit(records, { project: "/home/me/.keryx/assistant" }).map((r) => r.command)).toEqual(["ls", "cd /work/beta && bun test", "cd /work/alpha && git status"]);
  });

  test("the folder of a command is a leading cd, resolved against the cwd, else the cwd", () => {
    expect(projectOfCommand("cd /work/alpha && git log", "/ws")).toBe("/work/alpha");
    expect(projectOfCommand("cd 'my proj'; ls", "/ws")).toBe("/ws/my proj");
    expect(projectOfCommand("cd ~/code/x && ls", "/ws", "/home/me")).toBe("/home/me/code/x");
    expect(projectOfCommand("git status", "/ws")).toBe("/ws");
    expect(projectOfCommand("cd /work/alpha", "/ws")).toBe("/ws");
  });

  test("--since reads an ISO date or time, or a duration back from now", () => {
    const now = new Date("2026-12-20T12:00:00.000Z");
    expect(parseSince("24h", now)?.toISOString()).toBe("2026-12-19T12:00:00.000Z");
    expect(parseSince("30m", now)?.toISOString()).toBe("2026-12-20T11:30:00.000Z");
    expect(parseSince("7d", now)?.toISOString()).toBe("2026-12-13T12:00:00.000Z");
    expect(parseSince("2026-12-19", now)?.toISOString()).toBe("2026-12-19T00:00:00.000Z");
    expect(parseSince("2026-12-19T08:00:00Z", now)?.toISOString()).toBe("2026-12-19T08:00:00.000Z");
    expect(parseSince("yesterday", now)).toBeUndefined();
    expect(parseSince("12", now)).toBeUndefined();
  });

  test("the text names the result, how it was let run and where", () => {
    const store = memoryShellAuditStore();
    const journal = journalOn(store);
    journal.end(journal.start({ sessionId: "s1", command: "rm -rf build", cwd: "/ws", mode: "trust", approval: { via: "card", requestId: "acp-agent-3", recordId: "rec-1", by: "owner", where: "desktop", decision: "allow", at: "2026-12-20T10:00:00.500Z" } }), { status: "exited", exitCode: 2, isError: true, output: "nope", outputBytes: 4 });
    journal.end(journal.start({ sessionId: "s1", command: "bun run dev", cwd: "/ws", mode: "auto", approval: { via: "mode" } }), { status: "running", taskId: "t-7", isError: false, output: "listening" });
    journal.end(journal.start({ sessionId: "s1", command: "git push --force", cwd: "/ws", mode: "trust", approval: { via: "card", requestId: "acp-agent-4", recordId: "rec-2", by: "owner", where: "telegram", decision: "deny" } }), { status: "refused", isError: true, output: "" });
    const text = renderShellAuditText(listShellAudit(readShellAudit(store).records));
    expect(text).toContain("refused  card: denied in telegram [request rec-2] (trust)");
    expect(text).toContain("left running as task t-7  auto (auto)");
    expect(text).toContain("exit 2  card: allowed in desktop [request rec-1] (trust)");
    expect(text).toContain("  $ rm -rf build");
    expect(renderShellAuditText([], ["1 line(s) of the shell audit journal could not be read and were skipped"])).toBe(
      "No shell commands of the assistant chat are recorded.\nnote: 1 line(s) of the shell audit journal could not be read and were skipped\n",
    );
  });
});

describe("subagents (P4 slice 2)", () => {
  const fixer = { id: "sub:3", label: "fixer", mode: "general", spawnToolCallId: "call-9" };

  function threeRecords(): ShellAuditStore {
    const store = memoryShellAuditStore();
    const journal = journalOn(store);
    const own = journal.start({ sessionId: "s1", turnId: "turn-1", command: "git status", cwd: "/ws", mode: "trust", approval: { via: "mode" } });
    journal.end(own, { status: "exited", exitCode: 0, isError: false, output: "" });
    const child = journal.start({ sessionId: "s1", turnId: "turn-1", subagent: fixer, command: "bun test", cwd: "/ws/app", mode: "trust", approval: { via: "mode" } });
    journal.end(child, { status: "exited", exitCode: 1, isError: true, output: "1 fail" });
    const other = journal.start({ sessionId: "s1", turnId: "turn-2", subagent: { id: "sub:4", label: "scout", mode: "general" }, command: "ls", cwd: "/ws", mode: "ask",
      approval: { via: "card", requestId: "7", where: "desktop", decision: "deny" } });
    journal.end(other, { status: "refused", isError: true, output: "" });
    return store;
  }

  test("a record keeps the subagent that ran it and the chat turn; the chat's own has no subagent", () => {
    const { records, problems } = readShellAudit(threeRecords());
    expect(problems).toEqual([]);
    expect(records[0]).toMatchObject({ turnId: "turn-1" });
    expect(records[0]?.subagent).toBeUndefined();
    expect(records[1]).toMatchObject({ turnId: "turn-1", subagent: fixer, cwd: "/ws/app" });
  });

  test("--from keeps the chat's own, every subagent's, or one subagent's by label or id", () => {
    const { records } = readShellAudit(threeRecords());
    const commands = (from: string) => listShellAudit(records, { from }).map((record) => record.command);
    expect(commands("chat")).toEqual(["git status"]);
    expect(commands("subagent")).toEqual(["ls", "bun test"]);
    expect(commands("fixer")).toEqual(["bun test"]);
    expect(commands("sub:4")).toEqual(["ls"]);
    expect(commands("nobody")).toEqual([]);
  });

  test("the text names the subagent, its spawn call and the turn", () => {
    const { records } = readShellAudit(threeRecords());
    const text = renderShellAuditText(listShellAudit(records, { from: "fixer" }));
    expect(text).toContain("  by subagent fixer (sub:3, general) from spawn_subagent call call-9 in turn turn-1\n");
    expect(renderShellAuditText(listShellAudit(records, { from: "chat" }))).not.toContain("by subagent");
  });

  test("a start whose subagent is malformed is skipped as unreadable", () => {
    const store = memoryShellAuditStore([
      JSON.stringify({ v: 1, type: "start", record: { id: "x", sessionId: "s", pid: 1, command: "ls", cwd: "/", project: "/", mode: "ask",
        approval: { via: "mode" }, startedAt: "2026-12-20T10:00:00.000Z", subagent: { id: 3 } } }),
    ]);
    const { records, problems } = readShellAudit(store);
    expect(records).toEqual([]);
    expect(problems).toEqual(["1 line(s) of the shell audit journal could not be read and were skipped"]);
  });
});
