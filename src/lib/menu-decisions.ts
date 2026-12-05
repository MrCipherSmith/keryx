import type { DecisionDialog } from "../decisions/service";
import { randomUUID } from "node:crypto";
import { lstatSync, lutimesSync, readdirSync, unlinkSync } from "node:fs";
import path from "node:path";
import { looksLikeSecret, redactSensitiveText } from "../security/service";
import { hiddenInCard } from "./card-safe";
import { ensureKeryxSubdir, readConfigFile, writeOwnerOnlyFileAtomic } from "./config-dir";

export type MenuDecisionAnswer = { kind: "option"; choice: string } | { kind: "own"; text: string };
export interface MenuDecisionOption { id: string; label: string; description?: string }
export interface MenuDecisionHost {
  herdrTerminal?: string;
  herdrHome?: string;
  itermSession?: string;
  orcaTerminal?: string;
  appId?: string;
}
export function menuDecisionHost(env: NodeJS.ProcessEnv = process.env): MenuDecisionHost {
  const host: MenuDecisionHost = {};
  if (env.HC_TERMINAL_ID) {
    host.herdrTerminal = env.HC_TERMINAL_ID;
    if (env.HERDR_APP_HOME) host.herdrHome = env.HERDR_APP_HOME;
    else if (env.XDG_CONFIG_HOME) host.herdrHome = path.join(env.XDG_CONFIG_HOME, "herdr-app");
  }
  if (env.ITERM_SESSION_ID) host.itermSession = env.ITERM_SESSION_ID;
  if (env.ORCA_TERMINAL_HANDLE) host.orcaTerminal = env.ORCA_TERMINAL_HANDLE;
  if (env.__CFBundleIdentifier) host.appId = env.__CFBundleIdentifier;
  return host;
}
export interface MenuDecision {
  source: "shell" | "serve";
  sessionId: string;
  project: string;
  title: string;
  kind: "question" | "permission";
  detail: string;
  host?: MenuDecisionHost;
  approvalId?: string;
  options?: readonly MenuDecisionOption[];
  allowFreeform?: boolean;
}

const SAFE_DETAIL_BYTES = 8192;
const noop = (): void => {};

const PRIVATE_KEY = /^(?:env|environment|authorization|cookie|password|secret|token|api[_-]?key|credential)$/i;

function reviewable(text: string, size: number): boolean {
  return Buffer.byteLength(text) <= size && text.split("\n").every(line => !hiddenInCard(line))
    && !/"(?:env|environment|authorization|cookie|password|secret|token|api[_-]?key|credential)"\s*:/i.test(text)
    && !looksLikeSecret(text) && redactSensitiveText(text) === text;
}

/** Decode the tool input before presenting it: escapes in JSON can disguise a secret or an action. */
export function menuToolInput(input: string): string | undefined {
  if (Buffer.byteLength(input) > SAFE_DETAIL_BYTES) return;
  try {
    let privateValue = false;
    const parsed: unknown = JSON.parse(input, (key: string, value: unknown) => {
      if (PRIVATE_KEY.test(key) || !reviewable(key, 512) || (typeof value === "string" && !reviewable(value, SAFE_DETAIL_BYTES))) {
        privateValue = true;
      }
      return value;
    });
    return privateValue ? undefined : JSON.stringify(parsed, null, 2);
  } catch { return reviewable(input, SAFE_DETAIL_BYTES) ? input : undefined; }
}

function remove(file: string): void {
  try { unlinkSync(file); } catch { /* Optional UI; the owner and heartbeat also expire the record. */ }
}

const lastSweep = new Map<string, number>();
function pruneAbandoned(root: string): void {
  const now = Date.now();
  if (now - (lastSweep.get(root) ?? 0) < 60_000) return;
  lastSweep.set(root, now);
  for (const name of readdirSync(root)) {
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}(?:-reason)?(?:\.(?:answer|ack))?\.json$/.test(name)) continue;
    const file = path.join(root, name);
    try {
      const stat = lstatSync(file);
      if (!stat.isFile() || now - stat.mtimeMs < 60_000) continue;
      if (name.endsWith(".answer.json") || name.endsWith(".ack.json")) {
        remove(file);
        continue;
      }
      const record = readConfigFile(file);
      const pid: unknown = record.ok ? JSON.parse(record.text).pid : undefined;
      if (typeof pid !== "number" || !Number.isInteger(pid) || pid <= 0) continue;
      try { process.kill(pid, 0); } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ESRCH") remove(file);
      }
    } catch { /* A live owner can close the request during discovery. */ }
  }
}

function parseAnswer(text: string, options: readonly MenuDecisionOption[], allowFreeform: boolean): MenuDecisionAnswer | undefined {
  const answer: unknown = JSON.parse(text);
  if (!answer || typeof answer !== "object" || Object.keys(answer).length !== 2 || !("kind" in answer)) return;
  if (answer.kind === "option" && "choice" in answer && typeof answer.choice === "string" && options.some(o => o.id === answer.choice)) {
    return { kind: "option", choice: answer.choice };
  }
  if (answer.kind === "own" && allowFreeform && "text" in answer && typeof answer.text === "string" &&
      answer.text.trim() && Buffer.byteLength(answer.text) <= SAFE_DETAIL_BYTES) {
    return { kind: "own", text: answer.text.trim() };
  }
}

/** A live projection; the owning prompt remains authoritative and consumes at most one answer. */
export function publishMenuDecision(decision: MenuDecision, config: {
  dir?: string;
  onAnswer?: (answer: MenuDecisionAnswer) => boolean;
  privateDetails?: boolean;
  dialog?: DecisionDialog;
} = {}): () => void {
  if (process.platform !== "darwin") return noop;
  try {
    const dialog = config.dialog;
    if (dialog && (decision.source !== "shell" || decision.kind !== "question" ||
      !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(dialog.id))) return noop;
    const reasonStep = dialog?.step === "reason";
    const id = dialog ? dialog.id + (reasonStep ? "-reason" : "") : randomUUID();
    const root = ensureKeryxSubdir(["menu-decisions"], config.dir);
    pruneAbandoned(root);
    const base = path.join(root, id);
    const file = base + ".json", answerFile = base + ".answer.json", receipt = base + ".ack.json";
    const choices = decision.options ?? [];
    const showFull = !config.privateDetails && reviewable(decision.detail, SAFE_DETAIL_BYTES) && choices.length <= 16
      && choices.every(o => reviewable(o.id, 200) && reviewable(o.label, 1024) && reviewable(o.description ?? "", 2048));
    const detail = showFull ? decision.detail : "This request contains private, hidden or lengthy details. Review it in the original session.";
    const options = showFull ? choices.map(({ id, label, description }) => ({ id, label, description })) :
      choices.filter(o => decision.kind === "permission" && ["deny", "no", "cancel"].includes(o.id))
        .map(o => ({ id: o.id, label: "Decline" }));
    const allowFreeform = showFull && decision.kind === "question" && decision.allowFreeform === true;
    const title = reviewable(decision.title, 500) && !decision.title.includes("\n") ? decision.title : "Keryx session";
    writeOwnerOnlyFileAtomic(file, JSON.stringify({
      ...decision, host: reasonStep && dialog.answeredInDesktop ? undefined : decision.host,
      version: 1, id, reasonStep, pid: process.pid, createdMs: Date.now(), title, detail, options, allowFreeform,
    }));
    const heartbeat = setInterval(() => {
      try { const now = new Date(); lutimesSync(file, now, now); } catch { /* Desktop will drop the stale projection. */ }
    }, 5_000);
    heartbeat.unref();
    let polling: ReturnType<typeof setInterval> | undefined;
    const close = (): void => {
      clearInterval(heartbeat);
      clearInterval(polling);
      remove(file);
      remove(answerFile);
    };
    const onAnswer = config.onAnswer;
    if (onAnswer && (options.length > 0 || allowFreeform)) {
      polling = setInterval(() => {
        let applied = false;
        try {
          const stat = lstatSync(answerFile);
          if (stat.isFile() && stat.uid === process.getuid?.() && (stat.mode & 0o077) === 0 && stat.size <= 64 * 1024) {
            const read = readConfigFile(answerFile);
            const answer = read.ok ? parseAnswer(read.text, options, allowFreeform) : undefined;
            if (answer) applied = onAnswer(answer);
            if (applied && dialog?.step === "question") dialog.answeredInDesktop = true;
          }
        } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; }
        remove(answerFile);
        try {
          writeOwnerOnlyFileAtomic(receipt, JSON.stringify({ applied }));
          setTimeout(() => remove(receipt), 15_000).unref();
        } catch { /* A failed receipt must never replay an answer. */ }
        if (applied) close();
      }, 150);
      polling.unref();
    }
    return close;
  } catch { return noop; }
}
