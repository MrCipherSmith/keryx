import { Database } from "bun:sqlite";
import { join } from "node:path";
import { ensureKeryxSubdir, keryxDataDir } from "../lib/config-dir";
import type { WatcherKey } from "./watcher-types";

export function watcherTransaction<T>(action: (db: Database) => T): T {
  const root = ensureKeryxSubdir(["desktop-review"], keryxDataDir());
  const db = new Database(join(root, "watchers.sqlite"));
  try {
    db.exec("PRAGMA busy_timeout=8000");
    db.exec(`CREATE TABLE IF NOT EXISTS watchers (
      id TEXT PRIMARY KEY, cwd TEXT NOT NULL, target TEXT NOT NULL, state TEXT NOT NULL,
      intervalMinutes INTEGER NOT NULL, lastAttemptAt TEXT, lastSuccessAt TEXT, lastError TEXT,
      baseline TEXT, lease TEXT, pid INTEGER
    );
    CREATE TABLE IF NOT EXISTS review_github_accounts (project TEXT PRIMARY KEY, login TEXT, generation INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS review_github_account_intents (project TEXT PRIMARY KEY, ordinal INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS watcher_pauses (watcher TEXT PRIMARY KEY, generation INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS watcher_operation_order (id INTEGER PRIMARY KEY CHECK(id=1), ordinal INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS watcher_recovery_warnings (watcher TEXT PRIMARY KEY, warning TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS watcher_events (id INTEGER PRIMARY KEY, watcher TEXT NOT NULL, event TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS recent_watcher_events ON watcher_events(watcher, id DESC);
    CREATE TABLE IF NOT EXISTS review_pr_subscriptions (
      watcher TEXT NOT NULL, number INTEGER NOT NULL, topics TEXT NOT NULL, rebase INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (watcher, number)
    );
    CREATE TABLE IF NOT EXISTS review_pr_repairs (
      watcher TEXT NOT NULL, number INTEGER NOT NULL, settings TEXT NOT NULL,
      repositoryId TEXT NOT NULL, branch TEXT NOT NULL, generation TEXT NOT NULL,
      PRIMARY KEY (watcher, number)
    );
    CREATE TABLE IF NOT EXISTS review_pr_repair_runs (
      id TEXT PRIMARY KEY, watcher TEXT NOT NULL, number INTEGER NOT NULL,
      generation TEXT NOT NULL, pause INTEGER NOT NULL, cause TEXT NOT NULL, headSha TEXT NOT NULL,
      state TEXT NOT NULL, claimedAt INTEGER NOT NULL, plan TEXT,
      UNIQUE(watcher, number, generation, cause)
    );
    CREATE INDEX IF NOT EXISTS review_pr_repair_current ON review_pr_repair_runs(watcher, number, state);
    CREATE TABLE IF NOT EXISTS review_pr_rebase_attempts (
      watcher TEXT NOT NULL, number INTEGER NOT NULL, baseSha TEXT NOT NULL, headSha TEXT NOT NULL,
      PRIMARY KEY (watcher, number, baseSha, headSha)
    );
    CREATE TABLE IF NOT EXISTS review_pr_follow_attempts (
      watcher TEXT NOT NULL, number INTEGER NOT NULL, baseSha TEXT NOT NULL, headSha TEXT NOT NULL,
      PRIMARY KEY (watcher, number, baseSha, headSha)
    );
    CREATE TABLE IF NOT EXISTS review_pr_subscription_events (
      id INTEGER PRIMARY KEY, watcher TEXT NOT NULL, number INTEGER NOT NULL, event TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS review_pr_subscription_history ON review_pr_subscription_events(watcher, number, id DESC);
    CREATE TABLE IF NOT EXISTS review_rules (
      watcher TEXT NOT NULL, id TEXT NOT NULL, rule TEXT NOT NULL, armed INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (watcher, id)
    );
    CREATE TABLE IF NOT EXISTS review_pr_modes (
      watcher TEXT NOT NULL, number INTEGER NOT NULL, choice TEXT NOT NULL, armed INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (watcher, number)
    );
    CREATE TABLE IF NOT EXISTS review_rule_work (
      id TEXT PRIMARY KEY, watcher TEXT NOT NULL, number INTEGER NOT NULL, ruleId TEXT NOT NULL,
      baseSha TEXT NOT NULL, headSha TEXT NOT NULL, recipient TEXT, state TEXT NOT NULL,
      reason TEXT NOT NULL, at TEXT NOT NULL, runId TEXT, valid INTEGER NOT NULL DEFAULT 1,
      checked INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX IF NOT EXISTS review_rule_queue ON review_rule_work(watcher, state, number);
    CREATE INDEX IF NOT EXISTS review_rule_recorded_run ON review_rule_work(watcher, runId) WHERE runId IS NOT NULL;
    CREATE INDEX IF NOT EXISTS review_rule_history ON review_rule_work(watcher, at DESC);`);
    return db.transaction(() => {
      // Older Desktop builds already have subscriptions with activity topics.
      const columns = db.query<{ name: string }, []>("PRAGMA table_info(review_pr_subscriptions)").all();
      if (!columns.some(column => column.name === "rebase"))
        db.exec("ALTER TABLE review_pr_subscriptions ADD COLUMN rebase INTEGER NOT NULL DEFAULT 0");
      if (!columns.some(column => column.name === "follow"))
        db.exec("ALTER TABLE review_pr_subscriptions ADD COLUMN follow INTEGER NOT NULL DEFAULT 0");
      return action(db);
    }).immediate();
  } finally {
    db.close();
  }
}

export const watcherScope = (cwd: string, key: WatcherKey) =>
  JSON.stringify([cwd, key.repositoryId, key.viewer.toLowerCase()]);
