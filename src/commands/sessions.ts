// `keryx sessions` — list / fork / export / sync per-project interactive shell sessions.

import { sessionTree } from "../session/session-tree";
import {
  TranscriptUnreadableError,
  UnknownSessionError,
  describeRemote,
  exportSessionMarkdown,
  findSession,
  forkSession,
  listSessions,
  projectSessionsDir,
  resolveProjectRoot,
  sessionDir,
  shortSessionId,
} from "../session";
import { sessionLeaseState } from "../session/lease";
import { sessionSyncStatus, type SessionSyncStatus } from "../session/sync/status";
import { terminalSafe } from "../lib/terminal-safe";
import { sessionsForgetCommand, sessionsListHubCommand, sessionsPullCommand, sessionsShareCommand } from "./sessions-hub";
import { sessionsSyncCommand } from "./sessions-sync";

export async function sessionsCommand(args: string[]): Promise<void> {
  const sub = args[0] ?? "list";
  if (sub === "--help" || sub === "-h" || sub === "help") {
    printHelp();
    return;
  }

  const cwd = process.cwd();

  if (sub === "list" && args.includes("--hub")) {
    const code = await sessionsListHubCommand(args.slice(1));
    if (code !== 0) process.exitCode = code;
    return;
  }

  if (sub === "pull" || sub === "share" || sub === "forget") {
    const command = sub === "pull" ? sessionsPullCommand : sub === "share" ? sessionsShareCommand : sessionsForgetCommand;
    const code = await command(args.slice(1));
    if (code !== 0) process.exitCode = code;
    return;
  }

  if (sub === "list") {
    const asJson = args.includes("--json");
    const listed = listSessions(cwd).map((s) => ({ summary: s, lease: leaseColumn(cwd, s.id), sync: sessionSyncStatus(sessionDir(cwd, s.id)) }));
    if (asJson) {
      // An unreadable lease is `null` in JSON (unknown), `?` in the table. A session that never synced has `sync: null`.
      const rows = listed.map(({ summary, lease, sync }) => ({ ...summary, live: lease === "?" ? null : lease, sync: sync.state === "none" ? null : sync }));
      console.log(JSON.stringify({ schemaVersion: 1, project: resolveProjectRoot(cwd), sessions: rows }, null, 2));
      return;
    }
    if (listed.length === 0) {
      console.log(`No sessions for project ${resolveProjectRoot(cwd)}`);
      console.log(`(store: ${projectSessionsDir(cwd)})`);
      return;
    }
    console.log(`Project: ${resolveProjectRoot(cwd)}`);
    console.log(`Store:   ${projectSessionsDir(cwd)}`);
    console.log("");
    // The SYNC column is there only when a listed session has a sync state: a checkout that never synced keeps its table.
    const showSync = listed.some(({ sync }) => sync.state !== "none");
    console.log(
      pad("ID", 10) + pad("UPDATED", 22) + pad("MSGS", 6) + pad("LIVE", 7) + pad("MODEL", 24) + (showSync ? pad("SYNC", 10) : "") + "TITLE",
    );
    // Forks under the session they came from, one level deeper per generation.
    for (const { item: { summary: s, lease, sync }, depth, parentMissing } of sessionTree(listed, (row) => row.summary.id, (row) => row.summary.parentSessionId)) {
      const model =
        s.provider !== undefined && s.model !== undefined
          ? `${s.provider}/${s.model}`
          : s.model ?? "-";
      console.log(
        pad(shortSessionId(s.id), 10) +
          pad(s.updatedAt.slice(0, 19).replace("T", " "), 22) +
          pad(String(s.messageCount), 6) +
          pad(lease ?? "", 7) +
          // The provider and the model of a restored session are another machine's text, like its title below.
          pad(terminalSafe(clip(model, 22)).text, 24) +
          (showSync ? pad(sync.state === "none" ? "" : sync.state, 10) : "") +
          // A fork is marked in the listing rather than only in `--json`: the
          // ancestry is the whole point of the verb, and a row that looks
          // identical to an unrelated session hides it.
          `${depth > 0 ? `${"  ".repeat(depth - 1)}↳ ` : parentMissing ? "↳ " : ""}${terminalSafe(s.title).text}`,
      );
      // Flow 376 (AC4): a session driven from Telegram shows the topic and every interval.
      if (s.remote !== undefined) {
        console.log(`${" ".repeat(10)}⇄ ${describeRemote(s.remote)}`);
      }
      // A session whose history is not reaching the Hub says why, under its row.
      const trouble = syncTroubleLine(sync);
      if (trouble !== undefined) {
        console.log(`${" ".repeat(10)}${trouble}`);
      }
    }
    console.log("");
    console.log("Resume: keryx shell -r <id>   Continue last: keryx shell -c");
    return;
  }

  if (sub === "export") {
    const id = args[1];
    if (id === undefined || id.length === 0) {
      console.error("Usage: keryx sessions export <id>");
      process.exitCode = 1;
      return;
    }
    const found = findSession(cwd, id);
    if (found === undefined) {
      console.error(`No session "${id}" in this project.`);
      process.exitCode = 1;
      return;
    }
    // Guarded, because `loadContext` throws on a transcript it cannot read
    // rather than returning an empty one. Unguarded, that throw left `main()`
    // to print a stack trace carrying an absolute home-directory path, for a
    // condition — an oversized or non-regular transcript — the operator can act
    // on if simply told which file and why.
    try {
      console.log(exportSessionMarkdown(cwd, found.id));
    } catch (cause) {
      if (!(cause instanceof TranscriptUnreadableError)) {
        throw cause;
      }
      console.error(`Cannot export session "${found.id}": ${cause.message}`);
      process.exitCode = 1;
    }
    return;
  }

  if (sub === "sync") {
    const code = await sessionsSyncCommand(args.slice(1));
    if (code !== 0) process.exitCode = code;
    return;
  }

  if (sub === "fork") {
    const id = args[1];
    if (id === undefined || id.length === 0 || id.startsWith("-")) {
      console.error("Usage: keryx sessions fork <id> [--title \"<t>\"]");
      process.exitCode = 1;
      return;
    }
    const titleIndex = args.indexOf("--title");
    const title = titleIndex >= 0 ? args[titleIndex + 1] : undefined;
    if (titleIndex >= 0 && (title === undefined || title.length === 0)) {
      console.error("Usage: keryx sessions fork <id> [--title \"<t>\"]");
      process.exitCode = 1;
      return;
    }
    try {
      const forked = forkSession({ cwd, sourceIdOrPrefix: id, ...(title !== undefined ? { title } : {}) });
      if (args.includes("--json")) {
        console.log(
          JSON.stringify(
            {
              schemaVersion: 1,
              id: forked.handle.summary.id,
              parentSessionId: forked.source.id,
              title: forked.handle.summary.title,
              messageCount: forked.messageCount,
              archiveMessageCount: forked.archiveCount,
              dir: forked.handle.dir,
            },
            null,
            2,
          ),
        );
        return;
      }
      console.log(`Forked ${shortSessionId(forked.source.id)} -> ${shortSessionId(forked.handle.summary.id)}`);
      console.log(`  title:   ${terminalSafe(forked.handle.summary.title).text}`);
      console.log(`  parent:  ${forked.source.id}`);
      console.log(`  history: ${forked.messageCount} context / ${forked.archiveCount} archive`);
      console.log("");
      console.log(`Resume: keryx shell -r ${shortSessionId(forked.handle.summary.id)}`);
    } catch (cause) {
      if (cause instanceof UnknownSessionError) {
        console.error(`No session "${id}" in this project. Use \`keryx sessions list\`.`);
        process.exitCode = 1;
        return;
      }
      // Same reason `export` guards this: an unreadable transcript is an
      // operator-actionable condition, not a stack trace with a home path in it.
      if (cause instanceof TranscriptUnreadableError) {
        console.error(`Cannot fork session "${id}": ${cause.message}`);
        process.exitCode = 1;
        return;
      }
      throw cause;
    }
    return;
  }

  if (sub === "path") {
    console.log(projectSessionsDir(cwd));
    return;
  }

  console.error(`Unknown sessions subcommand: ${sub}`);
  printHelp();
  process.exitCode = 1;
}

/**
 * The LIVE column (specification §6.1): `live` when a shell holds the session —
 * this process included (`mine`) — `stale` when its holder stopped
 * heartbeating, null when nobody holds it. A gone holder reads as free. `?`
 * when the lease cannot be read (EACCES, ENOTDIR, ...): one bad lease must not
 * fail the whole listing (review F6).
 */
function leaseColumn(cwd: string, sessionId: string): "live" | "stale" | "?" | null {
  let state: ReturnType<typeof sessionLeaseState>["state"];
  try {
    state = sessionLeaseState(cwd, sessionId).state;
  } catch {
    return "?";
  }
  if (state === "live" || state === "mine") return "live";
  if (state === "stale") return "stale";
  return null;
}

/**
 * The second line of a row whose sync is `failing`, `blocked` or `stopped`: the
 * reason code and the last error, safe to print. Nothing for the other states.
 */
function syncTroubleLine(sync: SessionSyncStatus): string | undefined {
  if (sync.state !== "failing" && sync.state !== "blocked" && sync.state !== "stopped") return undefined;
  const why = [sync.reason, sync.detail].filter((part): part is string => part !== undefined && part.length > 0).join(": ");
  return terminalSafe(`! sync ${sync.state}${why.length > 0 ? `: ${why}` : ""}`).text;
}

function pad(s: string, n: number): string {
  return s.length >= n ? `${s.slice(0, n - 1)} ` : s + " ".repeat(n - s.length);
}

function clip(s: string, n: number): string {
  return s.length > n ? `${s.slice(0, n - 1)}…` : s;
}

export function printSessionsHelp(): void {
  printHelp();
}

function printHelp(): void {
  console.log(`keryx sessions

Per-project interactive shell sessions (isolated by git root / cwd).

Usage:
  keryx sessions list [--json]     List sessions for the current project
  keryx sessions list --hub [--json]
                                   List the sessions stored on the Team Hub that you can read
  keryx sessions sync [<id>] [--json]
                                   Send session history to the Team Hub now
  keryx sessions pull <hub-session-id> [--into <path>] [--yes] [--json]
                                   Restore a Hub session as a new local session
  keryx sessions share <id> --project | --private [--json]
                                   Let everyone with access to the project read a session, or keep it private
  keryx sessions forget <id> [--yes] [--json]
                                   Delete the Hub copy of a session (the local session stays)
  keryx sessions fork <id>         Branch a session into a new one (--title, --json)
  keryx sessions export <id>       Export transcript as Markdown
  keryx sessions path              Print the on-disk sessions directory

List columns: ID, UPDATED, MSGS, LIVE, MODEL, TITLE, and SYNC before TITLE when
a listed session has a sync state. LIVE is "live" when a
shell has the session open, "stale" when its holder stopped heartbeating, and
blank when no shell holds it. In --json every row carries "live": "live" |
"stale" | null.
SYNC is the state of the session's copy on the Team Hub: blank (never synced),
"pending" (history waits to be sent), "synced", "retrying" (a send failed and is
tried again), "failing" (several sends failed; still retried), "blocked"
(nothing can be sent until you change something) or "stopped" (the Hub copy was
deleted, or the session is over a size limit). A failing, blocked or stopped
session has a "! sync <state>: <reason>: <last error>" line under its row. In
--json every row carries "sync": null or { state, reason, detail, attempts, at }.
A session that was driven from a Telegram topic (/remote-control) has a
"⇄ remote <topic>: <from> - <to>" line under its row, one span per time remote
control was on; in --json the row carries "remote": { name, intervals }.

Sync (sessions sync): only interactive sessions of a checkout connected with
"keryx hub connect" are sent, in the mode set with "keryx hub session-sync":
off (the default; nothing is sent), manual (only this command sends) or auto
(sent after every completed turn; this command sends what is still waiting).
Without an id it sends every session of this project with unsent history; with
an id it sends that session, and retries one stopped by a size limit. The
personal Hub token is read from the environment variable the binding names
(KERYX_HUB_TOKEN unless "hub connect" was given another). The binding is looked
up for the checkout root. Exit code 1 when sync is off or a session was not sent.
KERYX_SESSION_SYNC=off turns the background sync of one keryx shell or keryx acp
process off; "sessions sync" itself is not affected.

Hub sessions: these commands use the checkout's Hub binding and the same token
variable, and exit 1 with a one-line reason on stderr when the checkout is not
connected, the token is missing or refused, or the Hub refuses or does not
answer. "list --hub" prints one row per stored session you can read (ID is what
pull, share and forget take; * marks one written by this installation, + a
working copy with uncommitted changes) and says when it cut the list at the page
limit. "pull" creates a NEW local session in this checkout, or in the one named
by --into, and prints its id, the line counts, the tool outputs withheld and how
the recorded repository, branch and commit compare with the checkout; a
different repository is asked on a terminal, and without one needs --yes. It has
no slate and no rewind data. "share" sets the visibility of a session you own
(private by default); <id> is a local session or a Hub session id. "forget"
deletes the Hub copy after you confirm (--yes without a terminal) and stops sync
for the local session, whose files stay.

Shell:
  keryx shell -c                   Continue the last session no other shell has open
  keryx shell -r [id]              Resume session (id / short id / title)
  keryx shell -r <id> --fork       Fork a session another shell has open
  keryx shell -r <id> --take-over  Take over a session whose holder is stale
`);
}
