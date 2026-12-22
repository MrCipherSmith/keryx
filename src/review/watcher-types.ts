// Serialized by the CLI and read by both Desktop hosts.
export interface WatcherKey {
  repo: string;
  repositoryId: string;
  viewer: string;
}

export interface WatcherEvent {
  kind:
    | "opened"
    | "left_open"
    | "push"
    | "review_requested"
    | "review_request_removed"
    | "review_submitted"
    | "draft_changed"
    | "rebase"
    | "repair"
    | "follow"
    | "decision"
    | "ci"
    | "updated";
  number: number;
  at: string;
  headSha: string;
  description: string;
  reviewer?: string;
}

export const PR_WATCH_TOPICS = ["reviews", "requests", "status", "checks"] as const;
export type PrWatchTopic = typeof PR_WATCH_TOPICS[number];

export interface PrRepairModel { provider: string; model: string }

export interface PrRepairSettings {
  model: PrRepairModel;
  conflicts: boolean;
  ci: boolean;
  /** Legacy grant to fix feedback, push, and post a reply. */
  reviews: boolean;
  /** Separate opt-in so older watcher binaries cannot publish a reply for a push-only grant. */
  reviewFixOnly?: boolean | undefined;
  draftWhileRepairing: boolean;
  readyAfterPush: boolean;
}

export interface PrRepairSource { repositoryId: string; branch: string }

export interface PrSubscription {
  number: number;
  topics: PrWatchTopic[];
  rebase?: true;
  /** Keep the viewer's Keryx review current: the watcher opens an update round on every new head. */
  follow?: true;
  repair?: PrRepairSettings;
  activity?: WatcherEvent[];
}

export interface WatcherSnapshot {
  version: 1;
  state: "disabled" | "enabled" | "paused";
  intervalMinutes: number;
  lastAttemptAt: string | null;
  lastSuccessAt: string | null;
  lastError: string | null;
  /** A poll succeeded, but an earlier attempt could not be recovered. */
  recoveryWarning?: string;
  /** False when the local schedule can be shown but access to repository activity has not been verified. */
  historyAvailable?: boolean;
  events: WatcherEvent[];
  /** Filled from the operating system by the control command. */
  installed: boolean;
  /** The host executing the watcher, which can differ from the Desktop host. */
  timer?: { backend: "launchd" | "systemd"; host: string } | undefined;
}

export const DEFAULT_WATCHER_MINUTES = 5;
