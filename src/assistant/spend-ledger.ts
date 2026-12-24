// The spend ledger's writer (assistant v2, AV-6.2; docs/decisions/assistant-v2/ADR-0006-memory-spend-errands.md §2).
//
// One JSON line per model call in `<data>/spend/<YYYY-MM-DD>.jsonl` (local date), written by the process that made the
// call. Every keryx process appends to the same file: a line goes out in one O_APPEND write, so lines of different
// processes never mix, the argument `src/trigger/record.ts` makes for its own ledger. A line holds who called which
// model, the tokens and the cost: never a prompt, a reply or a key.
//
// A price keryx does not know is `costUsd: null`, never 0. A write that fails is reported through `onError` and never
// reaches the model turn. The append does not block on a file that is not a regular one (`appendPrivateRecord`).
//
// On unless `KERYX_SPEND_LEDGER=0`: with it off nothing is written. The reader is `spend.ts`.

import { readdirSync, rmSync } from "node:fs";
import path from "node:path";
import type { NormalizedUsage } from "../harness/provider/types";
import { estimateTurnCostUsd } from "../harness/routing/turn-cost";
import { appendPrivateRecord, ensureKeryxSubdir, keryxDataDir } from "../lib/config-dir";
import { switchIsOnByDefault } from "../lib/switch-value";
import { assistantDrivenPath, ensureAssistantDir } from "./paths";

type Env = Readonly<Record<string, string | undefined>>;

export const SPEND_LEDGER_ENV = "KERYX_SPEND_LEDGER";
export const SPEND_VERSION = 1;
/** Day files older than this are deleted when the assistant process starts. */
export const SPEND_KEEP_DAYS = 90;
const SPEND_DIRNAME = "spend";
const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/;

export const SPEND_SURFACES = ["assistant-chat", "assistant-decider", "acp", "shell", "hub", "external", "child"] as const;
export type SpendSurface = (typeof SPEND_SURFACES)[number];
export type SpendCostBasis = "profile-estimate" | "provider-reported" | "unknown";

export interface SpendTokens {
  readonly in: number;
  readonly out: number;
  /** Subsets of `in`, as `NormalizedUsage` counts them. */
  readonly cacheRead: number;
  readonly cacheWrite: number;
}

/** One line of the ledger. */
export interface SpendLine {
  readonly v: typeof SPEND_VERSION;
  readonly at: string;
  /** The local date of `at`, which names the file. */
  readonly day: string;
  /** `null`: no session is known (`keryx agents external run`, a shell without a session). */
  readonly sessionId: string | null;
  readonly turnId?: string;
  readonly projectRoot: string;
  readonly surface: SpendSurface;
  /** On `child`: the surface of the session that started it, so the assistant chat's subagents count as the assistant's. */
  readonly parentSurface?: SpendSurface;
  readonly provider: string;
  readonly model: string;
  /** `null`: the call or run reported no token counts. */
  readonly tokens: SpendTokens | null;
  /** `null`: the price is not known. Never 0 for that. */
  readonly costUsd: number | null;
  readonly costBasis: SpendCostBasis;
}

export interface SpendCall {
  readonly sessionId: string | null;
  readonly turnId?: string | undefined;
  readonly projectRoot: string;
  readonly surface: SpendSurface;
  readonly parentSurface?: SpendSurface;
  readonly provider: string;
  readonly model: string;
  readonly usage: NormalizedUsage | undefined;
  /** False for an external agent's run: only a cost it reported itself is kept, keryx does not price its model. */
  readonly estimate?: boolean;
}

export interface SpendLedgerOptions {
  readonly env?: Env;
  /** The data root's test seam (`keryxDataDir`). */
  readonly dataDir?: string | undefined;
  /** Where the model profiles that price a call are read from (`keryxConfigDir`'s seam). */
  readonly configDir?: string | undefined;
  readonly now?: () => Date;
  /** A write that failed; the model call is not affected. */
  readonly onError?: ((message: string) => void) | undefined;
}

/** Whether this process writes the ledger. */
export function spendLedgerOn(env: Env = process.env): boolean {
  return switchIsOnByDefault(env[SPEND_LEDGER_ENV]);
}

/** `<data>/spend`, not created. */
export function spendDirPath(dataDir?: string): string {
  return path.join(keryxDataDir(dataDir), SPEND_DIRNAME);
}

/** The local date of `at`, `YYYY-MM-DD`. */
export function localDay(at: Date): string {
  const two = (n: number): string => String(n).padStart(2, "0");
  return `${String(at.getFullYear()).padStart(4, "0")}-${two(at.getMonth() + 1)}-${two(at.getDate())}`;
}

/** The day a file of the spend folder is for, or undefined when it is not a day file. */
export function dayOfSpendFile(name: string): string | undefined {
  return DAY_FILE.exec(name)?.[1];
}

/** What a call cost: the provider's own charge, else the profile's estimate, else unknown (`null`). */
function costOf(call: SpendCall, configDir: string | undefined): Pick<SpendLine, "costUsd" | "costBasis"> {
  const usage = call.usage;
  const charge = usage?.cost;
  if (charge !== undefined && charge.currency === "USD" && Number.isFinite(charge.amount) && charge.amount >= 0) {
    return { costUsd: charge.amount, costBasis: "provider-reported" };
  }
  const { inputTokens, outputTokens } = usage ?? {};
  // Half a count would price half a call, and an empty report says nothing about what the call cost.
  const counted = inputTokens !== undefined && outputTokens !== undefined && inputTokens + outputTokens > 0;
  if (call.estimate !== false && counted) {
    const estimate = estimateTurnCostUsd({
      providerId: call.provider,
      modelId: call.model,
      inputTokens,
      outputTokens,
      ...(usage?.cacheReadTokens === undefined ? {} : { cacheReadTokens: usage.cacheReadTokens }),
      ...(usage?.cacheWriteTokens === undefined ? {} : { cacheWriteTokens: usage.cacheWriteTokens }),
      ...(configDir === undefined ? {} : { userConfigDir: configDir }),
    });
    if (estimate !== undefined && Number.isFinite(estimate)) return { costUsd: estimate, costBasis: "profile-estimate" };
  }
  return { costUsd: null, costBasis: "unknown" };
}

function tokensOf(usage: NormalizedUsage | undefined): SpendTokens | null {
  if (usage === undefined || (usage.inputTokens === undefined && usage.outputTokens === undefined)) return null;
  return { in: usage.inputTokens ?? 0, out: usage.outputTokens ?? 0, cacheRead: usage.cacheReadTokens ?? 0, cacheWrite: usage.cacheWriteTokens ?? 0 };
}

/** Runs one ledger write; what it throws goes to `onError`, and nothing reaches the caller. */
function bestEffort(options: SpendLedgerOptions, what: string, write: () => void): void {
  try {
    if (spendLedgerOn(options.env)) write();
  } catch (error) {
    try {
      options.onError?.(`spend ledger: ${what} was not recorded (${error instanceof Error ? error.message : String(error)}); the work itself was not affected`);
    } catch {
      // A reporter that fails must not reach the model turn either.
    }
  }
}

/** An external agent's run as a call: `default` is the CLI's own model, and only a cost it reported is known. */
export function externalRunCall(run: { readonly agent: string; readonly model: string | undefined; readonly usage: NormalizedUsage | undefined }): Pick<SpendCall, "provider" | "model" | "usage" | "estimate"> {
  return { provider: run.agent, model: run.model ?? "default", usage: run.usage, estimate: false };
}

/** Append one model call. Never throws; does nothing while the ledger is off. */
export function recordSpend(call: SpendCall, options: SpendLedgerOptions = {}): void {
  bestEffort(options, "a model call", () => {
    const at = options.now?.() ?? new Date();
    const day = localDay(at);
    const line: SpendLine = {
      v: SPEND_VERSION,
      at: at.toISOString(),
      day,
      sessionId: call.sessionId,
      ...(call.turnId === undefined ? {} : { turnId: call.turnId }),
      projectRoot: call.projectRoot,
      surface: call.surface,
      ...(call.parentSurface === undefined ? {} : { parentSurface: call.parentSurface }),
      provider: call.provider,
      model: call.model,
      tokens: tokensOf(call.usage),
      ...costOf(call, options.configDir),
    };
    appendPrivateRecord(path.join(ensureKeryxSubdir([SPEND_DIRNAME], keryxDataDir(options.dataDir)), `${day}.jsonl`), JSON.stringify(line));
  });
}

/** One line of `<config>/assistant/driven.jsonl`: the assistant sent a text to a project's session. */
export interface DrivenSessionLine {
  readonly v: typeof SPEND_VERSION;
  /** When the send was made, before the session could answer it: its calls from here on are driven. */
  readonly at: string;
  readonly sessionId: string;
  readonly project: string;
  /** The errand the send was made for (errands.ts). */
  readonly errandId?: string;
}

/** Note that the assistant's send at `at` reached `sessionId`. `dir` is the assistant's config seam. Never throws. */
export function recordDrivenSession(send: { readonly at: Date; readonly sessionId: string; readonly project: string; readonly errandId?: string | undefined }, options: SpendLedgerOptions & { readonly dir?: string | undefined } = {}): void {
  bestEffort(options, "a driven session", () => {
    ensureAssistantDir(options.dir);
    const line: DrivenSessionLine = { v: SPEND_VERSION, at: send.at.toISOString(), sessionId: send.sessionId, project: send.project, ...(send.errandId === undefined ? {} : { errandId: send.errandId }) };
    appendPrivateRecord(assistantDrivenPath(options.dir), JSON.stringify(line));
  });
}

/** Delete the day files older than `SPEND_KEEP_DAYS` days. Other files are left alone. Never throws. */
export function pruneSpendLedger(options: { readonly dataDir?: string | undefined; readonly now?: Date } = {}): void {
  const now = options.now ?? new Date();
  const oldest = localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - SPEND_KEEP_DAYS));
  try {
    const dir = spendDirPath(options.dataDir);
    for (const name of readdirSync(dir)) {
      const day = dayOfSpendFile(name);
      if (day !== undefined && day < oldest) rmSync(path.join(dir, name), { force: true });
    }
  } catch {
    // No folder yet, or one that cannot be read: nothing to delete, and the next start tries again.
  }
}
