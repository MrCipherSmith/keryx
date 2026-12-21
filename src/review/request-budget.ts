import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { lstatSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import path from "node:path";
import type { ProviderPort } from "../harness/provider/types";
import { withReasoningEffortSentOf } from "../harness/provider/forward-reasoning-effort";
import { usageCounts } from "./run-usage";

export const REVIEW_REQUEST_BUDGET = "KERYX_REVIEW_REQUEST_BUDGET";
const dirPrefix = "review-request-budget-";
const database = "usage.sqlite";

type Limits = { tokens: number | null; deadline: number | null };

export function tokenThresholdReason(limit: number, used: number): string {
  return `token budget ${limit} reached (${used} reported tokens used)`;
}

export function timeLimitReason(minutes: number): string {
  return `wall-clock minute budget ${minutes} exceeded`;
}

export function createRequestBudget(runDir: string, tokens?: number, deadline?: number) {
  if (tokens === undefined && deadline === undefined) return;
  const directory = mkdtempSync(path.join(realpathSync(runDir), dirPrefix));
  const file = path.join(directory, database);
  const close = () => rmSync(directory, { recursive: true, force: true });
  try {
    const db = new Database(file);
    try {
      db.run("CREATE TABLE limits(tokens INTEGER, deadline INTEGER)");
      db.run("INSERT INTO limits VALUES (?, ?)", [tokens ?? null, deadline ?? null]);
      db.run("CREATE TABLE receipts(id TEXT PRIMARY KEY, tokens INTEGER NOT NULL)");
    } finally { db.close(); }
    return { file, close, reportedTokens: () => requestBudgetDb(file, reportedTokens) };
  } catch (error) {
    close();
    throw error;
  }
}

export function requestBudgetFile(env: Readonly<NodeJS.ProcessEnv>): string | undefined {
  const file = env[REVIEW_REQUEST_BUDGET];
  if (!file) return;
  const parent = path.dirname(file);
  const invalid = "The review request budget could not be verified.";
  if (!path.isAbsolute(file) || path.basename(file) !== database || !path.basename(parent).startsWith(dirPrefix)) {
    throw new Error(invalid);
  }
  const dir = lstatSync(parent), source = lstatSync(file);
  if (!dir.isDirectory() || !source.isFile() || (dir.mode & 0o077) !== 0 || realpathSync(parent) !== parent ||
      dir.uid !== source.uid || (process.getuid && dir.uid !== process.getuid())) {
    throw new Error(invalid);
  }
  return file;
}

function reportedTokens(db: Database): number {
  return db.query<{ used: number }, []>("SELECT coalesce(sum(tokens),0) AS used FROM receipts").get()!.used;
}

function requestBudgetDb<T>(file: string, action: (db: Database) => T): T {
  const db = new Database(file, { create: false, readwrite: true });
  try {
    db.run("PRAGMA busy_timeout=5000");
    return action(db);
  } finally { db.close(); }
}

export function guardReviewRequests(port: ProviderPort, file?: string): ProviderPort {
  if (!file) return port;
  let limits: Limits | undefined;
  return withReasoningEffortSentOf(port, {
    describe: (modelId) => port.describe(modelId),
    async *stream(request, options) {
      requestBudgetDb(file, db => {
        limits ??= db.query<Limits, []>("SELECT tokens,deadline FROM limits").get() ?? undefined;
        if (!limits) throw new Error("The review request budget could not be read.");
        if (limits.deadline !== null && Date.now() >= limits.deadline) throw new Error("The review time limit has expired.");
        if (limits.tokens !== null) {
          const used = reportedTokens(db);
          if (used >= limits.tokens) throw new Error(tokenThresholdReason(limits.tokens, used));
        }
      });
      const id = randomUUID();
      for await (const event of port.stream(request, options)) {
        if (limits?.tokens != null && event.kind === "usage_update" && event.usage !== undefined) {
          const tokens = usageCounts(event.usage).totalTokens;
          if (tokens !== undefined) requestBudgetDb(file, db => {
            // A stream's cumulative updates replace each other. Once observed, a
            // threshold crossing cannot reopen admission on a smaller receipt.
            db.run("INSERT INTO receipts VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET tokens=max(tokens,excluded.tokens)", [id, tokens]);
          });
        }
        yield event;
      }
    },
  });
}
