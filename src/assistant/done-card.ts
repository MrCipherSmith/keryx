// The "done" card (assistant v2 P5, AV-5.2 and AV-5.4 Continue): one Telegram message when a turn the assistant chat
// started in a project session ends, with Continue and Dismiss.
//
// The chat's process writes the card (`queueDoneCard`), one file per card in `<assistant dir>/done-cards/`. The
// assistant process posts it, keeps its message id in the same file and removes the file once the card is closed
// (`createDoneCardPublisher`). So a restart between the end and the post neither loses the card nor posts it twice. What
// is left is the instant between Telegram taking the message and the id being written: a crash there posts it again.
//
// Continue is for the card's session only, and that is checked in code: the turn it starts can send to that session and no
// other (`continueTargetOf`, read by project_session_send), and Keryx Desktop refuses the text when the project shows
// another session. The card, closed as "Continued" by the press, is then corrected (`noteNotContinued`).
//
// The card is a registry request (ADR-0001, source `telegram-escalation`): the assistant process opens it, and whichever
// surface the owner answers on settles it, from any process (the journal's first settle line wins). Only the call whose
// settle won has an effect, so a second press, or a press after Dismiss or expiry, is refused in the record's words.
//
// The summary is text a project session wrote. It leaves the machine only through the run report's rules
// (`sanitiseNotifyText`: controls out, secrets scrubbed, links defanged), with the project and home folders shortened, and it is shown to the owner only: neither the
// record nor the text Continue puts into the chat carries any of it.

import { randomBytes } from "node:crypto";
import { readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { checkTelegramHtml, escapeHtml, isNotModified, renderTelegramHtml } from "../remote/format-html";
import { type BotApi, type InlineKeyboard, isBotApiError } from "../remote/types";
import { redactSensitiveLines } from "../security/service";
import { RUN_REPORT_BLOCK_REASON_MAX, RUN_REPORT_SUMMARY_MAX, defangLinks, sanitiseNotifyText } from "../trigger/run-report";
import { queueIncoming } from "./chat-mailbox";
import { shortenFolders } from "./digest";
import { callbackData, type TelegramEventSink } from "./escalation";
import { assistantDirPath, ensureAssistantDir } from "./paths";
import { lateAnswerNotice, registryClosure } from "./registry-closure";
import type { RequestRecord, RequestRegistry } from "./request-registry";
import { drivenSessionName } from "./driven-sessions";
import type { AssistantTelegramConfig } from "./telegram-config";
import { hubTopicRow, sendToAssistantTopic } from "./telegram-topic";

export type DoneOutcome = "answered" | "failed" | "cancelled" | "closed";
export type DoneChoice = "continue" | "dismiss";

const DONE_CARDS_DIRNAME = "done-cards";
/** A card nobody answered expires after this long, and one that could not be posted by then is dropped. */
export const DONE_CARD_TTL_MS = 24 * 60 * 60_000;
/** The longest a card is held, counted from its turn's end: well before it is too old to post, whatever its hold says. */
export const DONE_CARD_HOLD_MAX_MS = 12 * 60 * 60_000;
/** Failed closing edits before a card's buttons are left as they are (a press is then still refused). */
const MAX_CLOSE_ATTEMPTS = 5;
const RETRY_BASE_MS = 5_000;
const RETRY_MAX_MS = 10 * 60_000;
const LABEL_MAX = 160;
const TASK_MAX = 100;
/** A line that opens or closes a code block, its language word included. */
const FENCE_LINE = /^[ \t]*(?:`{3,}|~{3,})[ \t]*[\w+#.-]*[ \t]*$/;
/** How long a continued card is kept after the press, for the word that its send was refused after all. */
export const CONTINUE_WATCH_MS = 60 * 60_000;

/** Time-ordered, so cards are posted in the order the turns ended. */
const CARD_ID = /^done-\d{15}-[0-9a-f]{8}$/;

/** What the end of a driven turn gives the card. */
export interface DoneCardInput {
  readonly status: DoneOutcome;
  /** The project's root folder. */
  readonly project: string;
  /** The project session, as keryx mints ids; absent when the client named none (the card then offers no Continue). */
  readonly sessionId?: string;
  /** The assistant chat's session that sent the work: the view that shows the card in Keryx Desktop. */
  readonly chatSession: string;
  /** The session's final message, as it came. */
  readonly text: string;
  /** What the session was asked to do: the card's title. */
  readonly task?: string;
  /** Why there is no answer, as Keryx Desktop said it. */
  readonly reason?: string;
  /** The card is not posted before this time, ms, unless it is released first (`releaseDoneCard`). */
  readonly holdUntil?: number;
}

interface DoneMessage {
  readonly chatId: number;
  readonly threadId: number;
  readonly messageId: number;
  /** What was posted, without its closing line. */
  readonly text: string;
}

export interface DoneCard {
  readonly id: string;
  readonly at: string;
  readonly status: DoneOutcome;
  readonly project: string;
  readonly sessionId?: string;
  readonly chatSession: string;
  /** Sanitised before it reached the disk, its line breaks kept. */
  readonly summary: string;
  /** What the session was asked to do, sanitised too. */
  readonly task?: string;
  readonly reason?: string;
  /** Absent until the card is in Telegram. */
  readonly message?: DoneMessage;
  /** The card was closed as continued; it is kept for {@link CONTINUE_WATCH_MS}. */
  readonly closed?: true;
}

const OUTCOME: Readonly<Record<DoneOutcome, { icon: string; word: string }>> = {
  answered: { icon: "✅", word: "Done" },
  failed: { icon: "⚠️", word: "Failed" },
  cancelled: { icon: "⏹️", word: "Stopped" },
  closed: { icon: "🚪", word: "Closed before it answered" },
};

const CHOICE_LABEL: Readonly<Record<DoneChoice, string>> = { continue: "Continue", dismiss: "Dismiss" };
/** The record's `reason` for each answer: the word every surface closes the card with (registry-closure.ts). */
const CHOICE_DONE: Readonly<Record<DoneChoice, string>> = { continue: "continued", dismiss: "dismissed" };

const cardsDir = (dir: string | undefined): string => path.join(assistantDirPath(dir), DONE_CARDS_DIRNAME);
const cardFile = (dir: string | undefined, id: string): string => path.join(cardsDir(dir), `${id}.json`);
const clean = (text: string, max: number): string => sanitiseNotifyText(text, max, redactSensitiveLines);

/**
 * Endings of ordinary files. Several are top-level domains too (`.sh`, `.md`, `.rs`, `.py`), so Telegram would link such a
 * name. The common web endings (com, net, org, io, app, ai, dev) are left out: `evil.com` is a host, not a file.
 */
const FILE_ENDINGS =
  "astro|bash|bat|bz2|c|cc|cfg|cjs|clj|cmake|conf|cpp|cs|csproj|css|csv|cts|cxx|dart|diff|docx|ejs|elm|env|erb|erl|ex|example|exs|fish|gif|go|gql|gradle|graphql|gz|h|hbs|hcl|hpp|hs|htm|html|ico|ini|ipynb|java|jpeg|jpg|js|json|jsonc|jsonl|jsx|kt|kts|less|lock|lockb|log|lua|m|map|md|mdc|mdx|mjs|mm|mts|nim|nix|patch|pdf|php|pl|plist|png|prisma|properties|proto|ps1|py|pyi|r|rb|rs|rst|sass|scala|scss|sh|snap|so|sql|sqlite|svelte|svg|swift|tar|tf|tfvars|toml|ts|tsv|tsx|txt|vue|wasm|webp|xml|yaml|yml|zig|zip|zsh";
/**
 * A bare file name or path (`src/sum.js`, `~/.config/x.toml`, `sum.js:12`, `Dockerfile.dev`, `.env.local`), not part of a link
 * or of a host: a scheme, a `//host`, a path under a dotted name or a query after it leaves it to be defanged.
 */
// A name may use the letters of any alphabet. The same set bounds it on both sides, so a name is never cut out of a
// longer word: a host under a non-Latin top level stays one word and is disarmed with the rest of the text.
const W = "\\p{L}\\p{N}\\p{M}_";
const FILE_NAME = new RegExp(
  `((?<![${W}./:@~?=&%-])(?:~/|\\.{1,2}/|/)?(?:\\.?[${W}-]+(?:\\.\\d[${W}-]*)*/)*` +
    `(?:(?:[Dd]ockerfile|Containerfile|Makefile)(?:\\.[${W}-]+)+|\\.env(?:\\.[${W}-]+)+|\\.?[${W}-]+(?:\\.[${W}-]+)*\\.(?:${FILE_ENDINGS}))` +
    `(?::\\d+){0,2}(?![${W}/@=&%-]|\\.[${W}]|:/|:[${W}]|\\?[${W}=&%]))`,
  "gu",
);
/** Links made unclickable, file names left as they are: `show` says how a name is written. */
const defangBesideNames = (text: string, show: (name: string) => string): string =>
  text
    .replace(/[\u3002\uff0e\uff61]/g, ".")
    .split(FILE_NAME)
    .map((piece, i) => (i % 2 === 1 ? show(piece) : defangLinks(piece)))
    .join("");
/** Links made unclickable, except inside `code`, where Telegram makes none; a bare file name is made code. */
const defangOutsideCode = (line: string): string =>
  line
    .split(/(`[^`]+`)/)
    .map((part, i) => (i % 2 === 1 ? part : defangBesideNames(part, (name) => `\`${name}\``)))
    .join("");
/** For one line that is not Markdown (the card's title): the names stay bare here and are marked as code when rendered. */
const cleanTitle = (text: string, max: number): string => sanitiseNotifyText(text, max, redactSensitiveLines, (inside) => defangBesideNames(inside, (name) => name));
/** A title as Telegram HTML: its file names as code, so that Telegram makes no link of them. */
const titleHtml = (title: string): string =>
  title
    .split(FILE_NAME)
    .map((piece, i) => (i % 2 === 1 ? `<code>${escapeHtml(piece)}</code>` : escapeHtml(piece)))
    .join("");

/** As `clean`, with the line breaks and the code kept. Redacted whole first: a secret may run over several lines. */
function cleanLines(text: string, max: number): string {
  let fenced = false;
  const lines = redactSensitiveLines(text)
    .split(/\r?\n/)
    .map((line) => {
      const fence = FENCE_LINE.test(line);
      if (fence) fenced = !fenced;
      const shown = sanitiseNotifyText(line, max, redactSensitiveLines, fenced || fence ? (inside) => inside : defangOutsideCode);
      return `${/^[ \t]*/.exec(line)?.[0] ?? ""}${shown}`.trimEnd();
    });
  const points = Array.from(lines.join("\n").replace(/\n{3,}/g, "\n\n").trim());
  return points.length <= max ? points.join("") : `${points.slice(0, max - 1).join("")}…`;
}

export function isDoneRecord(record: Pick<RequestRecord, "source">): boolean {
  return record.source.kind === "telegram-escalation";
}

function writeCard(dir: string | undefined, card: DoneCard): void {
  ensureAssistantDir(dir, DONE_CARDS_DIRNAME);
  writeOwnerOnlyFileAtomic(cardFile(dir, card.id), `${JSON.stringify(card)}\n`);
}

/** The words that correct a card closed as continued: a file of its own, so the two processes never write the same one. */
const notContinuedFile = (dir: string | undefined, id: string): string => path.join(cardsDir(dir), `${id}.not-continued`);

/**
 * The hold of a card whose end may still finish its errand: the time it is held until, or `dropped`. A file of its own for
 * the same reason: the chat process renews it while the assistant process may be writing the card.
 */
const holdFile = (dir: string | undefined, id: string): string => path.join(cardsDir(dir), `${id}.hold`);
const DROPPED = "dropped";

function writeHold(dir: string | undefined, id: string, value: string): void {
  ensureAssistantDir(dir, DONE_CARDS_DIRNAME);
  writeOwnerOnlyFileAtomic(holdFile(dir, id), value);
}

/** Until when card `id` is held, ms; `dropped` when it is never to be posted; undefined when it is free to go. */
export function doneCardHold(dir: string | undefined, id: string): number | "dropped" | undefined {
  const read = readConfigFile(holdFile(dir, id));
  if (!read.ok) return undefined;
  if (read.text === DROPPED) return DROPPED;
  const until = Number(read.text);
  return Number.isFinite(until) ? until : undefined;
}

/** False when the card's file is still there. */
function removeCard(dir: string | undefined, id: string): boolean {
  try {
    rmSync(notContinuedFile(dir, id), { force: true });
    rmSync(cardFile(dir, id), { force: true });
    rmSync(holdFile(dir, id), { force: true });
    return true;
  } catch {
    return false;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function parseMessage(value: unknown): DoneMessage | undefined {
  if (!isRecord(value)) return undefined;
  const { chatId, threadId, messageId, text } = value;
  if (typeof chatId !== "number" || typeof threadId !== "number" || typeof messageId !== "number" || typeof text !== "string") return undefined;
  return { chatId, threadId, messageId, text };
}

function parseCard(id: string, value: unknown): DoneCard | undefined {
  if (!isRecord(value)) return undefined;
  const { at, status, project, sessionId, chatSession, summary, task, reason } = value;
  if (typeof at !== "string" || typeof project !== "string" || typeof chatSession !== "string" || typeof summary !== "string") return undefined;
  if (typeof status !== "string" || !Object.hasOwn(OUTCOME, status)) return undefined;
  const message = parseMessage(value["message"]);
  return {
    id,
    at,
    status: status as DoneOutcome,
    project,
    chatSession,
    summary,
    ...(typeof sessionId === "string" ? { sessionId } : {}),
    ...(typeof task === "string" ? { task } : {}),
    ...(typeof reason === "string" ? { reason } : {}),
    ...(message === undefined ? {} : { message }),
    ...(value["closed"] === true ? { closed: true as const } : {}),
  };
}

export function readDoneCard(dir: string | undefined, id: string): DoneCard | undefined {
  if (!CARD_ID.test(id)) return undefined;
  const read = readConfigFile(cardFile(dir, id));
  if (!read.ok) return undefined;
  try {
    return parseCard(id, JSON.parse(read.text));
  } catch {
    return undefined;
  }
}

/** The cards not closed yet, oldest first. */
export function listDoneCards(dir: string | undefined): DoneCard[] {
  let names: string[];
  try {
    names = readdirSync(cardsDir(dir));
  } catch {
    return [];
  }
  return names
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => readDoneCard(dir, name.slice(0, -".json".length)))
    .filter((card) => card !== undefined);
}

/** True for a time that cannot be read, too: such a card must not stay for good. */
const isOld = (at: string, now: number): boolean => !(now - Date.parse(at) <= DONE_CARD_TTL_MS);

/** Write the card of one ended turn for the assistant process to post. Its text is sanitised here, before the disk. */
export function queueDoneCard(dir: string | undefined, input: DoneCardInput, now: number = Date.now()): DoneCard {
  // Nobody posts them while the assistant process is off: the ones too old to post go here.
  for (const old of listDoneCards(dir)) if (old.message === undefined && isOld(old.at, now)) removeCard(dir, old.id);
  // An absolute path names the owner's account, so it leaves the machine as the digest writes it.
  const short = (text: string): string => shortenFolders(text, { projects: [input.project], home: os.homedir() });
  const reason = input.reason === undefined ? "" : clean(short(input.reason), RUN_REPORT_BLOCK_REASON_MAX);
  const task = input.task === undefined ? "" : cleanTitle(short(input.task), TASK_MAX);
  const card: DoneCard = {
    id: `done-${String(now).padStart(15, "0")}-${randomBytes(4).toString("hex")}`,
    at: new Date(now).toISOString(),
    status: input.status,
    project: input.project,
    ...(input.sessionId === undefined ? {} : { sessionId: input.sessionId }),
    chatSession: input.chatSession,
    summary: cleanLines(short(input.text), RUN_REPORT_SUMMARY_MAX),
    ...(task === "" ? {} : { task }),
    ...(reason === "" ? {} : { reason }),
  };
  // Before the card: the assistant process must never see it without its hold.
  if (input.holdUntil !== undefined) writeHold(dir, card.id, String(input.holdUntil));
  writeCard(dir, card);
  return card;
}

/** Hold card `id` until `until`, ms, if it is still waiting to be posted. */
export function holdDoneCard(dir: string | undefined, id: string, until: number): void {
  const card = readDoneCard(dir, id);
  if (card !== undefined && card.message === undefined) writeHold(dir, id, String(until));
}

/**
 * The held card may be posted now, or, with `drop`, never: another message told the owner of the same end. One that is in
 * Telegram already stays as it is.
 */
export function releaseDoneCard(dir: string | undefined, id: string, drop: boolean): void {
  if (!drop) {
    rmSync(holdFile(dir, id), { force: true });
    return;
  }
  const card = readDoneCard(dir, id);
  if (card !== undefined && card.message === undefined) writeHold(dir, id, DROPPED);
}

/**
 * "<project> · <what was asked>", else the start of the session id. Never the session's title: that is what its first
 * message was about, which may be days old.
 */
function cardLabel(card: Pick<DoneCard, "project" | "sessionId" | "task">): string {
  const folder = path.basename(card.project) || card.project;
  return cleanTitle(`${folder} · ${card.task ?? card.sessionId?.slice(0, 8) ?? "session"}`, LABEL_MAX);
}

/** The session's message as a reply is shown: folded in a quote, unless it holds code or a quote, which cannot nest there. */
function summaryHtml(summary: string): string {
  const html = renderTelegramHtml(summary);
  // What was left as it is because it is code must have come out as code (a cut may have taken a closing mark).
  const outside = html.replace(/<(pre|code)\b[\s\S]*?<\/\1>/g, " ").replace(/<[^>]*>/g, " ");
  if (defangLinks(outside) !== outside) return `<blockquote>${escapeHtml(defangLinks(summary))}</blockquote>`;
  const shown = /<pre|<blockquote/.test(html) ? html : `<blockquote>${html}</blockquote>`;
  return checkTelegramHtml(shown).ok ? shown : `<blockquote>${escapeHtml(summary)}</blockquote>`;
}

/** The card's text as Telegram HTML. */
export function renderDoneCard(card: DoneCard): string {
  const { icon, word } = OUTCOME[card.status];
  return [
    `${icon} <b>${word}</b> · ${titleHtml(cardLabel(card))}`,
    ...(card.reason === undefined ? [] : [`<i>${escapeHtml(card.reason)}</i>`]),
    card.summary === "" ? "<i>The session left no final message.</i>" : summaryHtml(card.summary),
  ].join("\n");
}

const choicesOf = (card: Pick<DoneCard, "sessionId">): DoneChoice[] => (card.sessionId === undefined ? ["dismiss"] : ["continue", "dismiss"]);

function keyboard(card: DoneCard): InlineKeyboard {
  return [choicesOf(card).map((choice) => ({ text: `${choice === "continue" ? "▶️ " : ""}${CHOICE_LABEL[choice]}`, callback_data: callbackData(choice, card.id) }))];
}

/** The record's question: keryx's own words and the card's label, never the session's message. */
function openRecord(registry: RequestRegistry, card: DoneCard): RequestRecord {
  return registry.open({
    id: card.id,
    source: { kind: "telegram-escalation", sessionId: card.sessionId ?? "unknown", project: card.project },
    kind: "question",
    question: {
      text: `${cardLabel(card)}: ${OUTCOME[card.status].word.toLowerCase()}. ${card.sessionId === undefined ? "Dismiss this?" : "Continue this session?"}`,
      options: choicesOf(card).map((choice) => ({ id: choice, label: CHOICE_LABEL[choice] })),
    },
    by: "keryx",
    where: "telegram",
  });
}

/** What Continue puts into the assistant chat: fixed words, the card, the project and the session id. Nothing the session wrote. */
export function continueText(cardId: string, project: string, sessionId: string): string {
  const root = project.replace(/[\n\r]/g, " ");
  const name = (path.basename(root) || root).replace(/"/g, " ");
  return (
    `[Continue pressed on result card ${cardId} of a project session you drive: project "${name}" (${root}), session ${sessionId}] ` +
    `Send this session the text "Continue." with project_session_send, sessionId ${sessionId}. If it is refused, send nothing else and tell me which session is open.`
  );
}

/** The one session a Continue may be sent to. */
export interface ContinueTarget {
  readonly cardId: string;
  readonly project: string;
  readonly sessionId: string;
}

const CONTINUE_LINE = /\[Continue pressed on result card (done-\d{15}-[0-9a-f]{8}) of a project session you drive: project "[^"\n]*" \((.*)\), session ([^\s\]]+)\]/;

/** The target of the turn `prompt` starts, when a Continue started it. A prompt that only quotes the line is held to it too. */
export function continueTargetOf(prompt: string | undefined): ContinueTarget | undefined {
  const [, cardId, project, sessionId] = CONTINUE_LINE.exec(prompt ?? "") ?? [];
  return cardId === undefined || project === undefined || sessionId === undefined ? undefined : { cardId, project, sessionId };
}

/** Why a Continue reached no session: another one is open (`open`, its id), the client cannot check that, no Keryx Desktop is attached to the background chat, or it took nothing. */
export type NotContinued = { readonly why: "other-session"; readonly open: string } | { readonly why: "client-too-old" | "no-desktop" | "not-taken" };

function refusalWords(dir: string | undefined, card: DoneCard, refusal: NotContinued): string {
  if (refusal.why === "other-session") {
    return `${path.basename(card.project) || "the project"} has another session open: ${drivenSessionName(dir, refusal.open) ?? `session ${refusal.open.slice(0, 8)}`}. Nothing was sent.`;
  }
  if (refusal.why === "no-desktop") return "no Keryx Desktop is attached. Open Keryx Desktop and write to the session again.";
  return refusal.why === "client-too-old"
    ? "this Keryx Desktop cannot send to one named session. Update it, or write to the session there."
    : "it was not handed to the session.";
}

/**
 * The send of a Continue was refused: the card, closed as continued, is corrected on the assistant process's next poll.
 * Returns the words, for the chat. Nothing in them is the session's or the client's own text.
 */
export function noteNotContinued(dir: string | undefined, cardId: string, refusal: NotContinued): string | undefined {
  const card = readDoneCard(dir, cardId);
  if (card === undefined) return undefined;
  const text = clean(`Not continued: ${refusalWords(dir, card, refusal)}`, RUN_REPORT_BLOCK_REASON_MAX);
  writeOwnerOnlyFileAtomic(notContinuedFile(dir, cardId), text);
  return text;
}

/** The text of a Continue was taken after all (a second try in the same turn): the correction goes, if not yet shown. */
export function clearNotContinued(dir: string | undefined, cardId: string): void {
  rmSync(notContinuedFile(dir, cardId), { force: true });
}

export interface DoneAnswerInput {
  readonly dir?: string;
  readonly registry: RequestRegistry;
  readonly id: string;
  readonly choice: DoneChoice;
  readonly where: "telegram" | "desktop";
  /** Whether the assistant chat can take the text of a Continue now. */
  readonly chatTakesMessages: () => boolean;
  readonly now?: () => number;
}

export const CONTINUE_NOT_OPEN = "The assistant chat is not open, so nothing was sent. Open it in Keryx Desktop and press again.";

/** The record as it stands after an expiry: expired now, or settled another way meanwhile. */
function expire(registry: RequestRegistry, id: string): RequestRecord | undefined {
  registry.settle(id, "expired", { by: "keryx", where: "deadline", reason: "not answered within a day" });
  return registry.get(id);
}

/**
 * The owner answered a done card, on any surface: settle its record and, when this call's settle won and the answer is
 * Continue, put the fixed text into the assistant chat. `message` is what the owner is told.
 */
export function answerDoneCard(input: DoneAnswerInput): { readonly ok: boolean; readonly message: string } {
  const { dir, registry, id, choice, where } = input;
  const now = (input.now ?? Date.now)();
  registry.refresh();
  const record = registry.get(id);
  if (record === undefined || !isDoneRecord(record)) return { ok: false, message: "Unknown request." };
  if (record.state !== "open") return { ok: false, message: lateAnswerNotice(record) };
  if (isOld(record.history[0]?.at ?? "", now)) return { ok: false, message: lateAnswerNotice(expire(registry, id) ?? record) };
  const { project, sessionId } = record.source;
  if (record.question?.options.some((option) => option.id === choice) !== true) return { ok: false, message: "That answer is not offered for this request." };
  // Before the settle: a Continue nobody can take leaves the card open for a later press.
  if (choice === "continue" && !input.chatTakesMessages()) return { ok: false, message: CONTINUE_NOT_OPEN };
  const settled = registry.settle(id, "answered", { by: "owner", where, reason: CHOICE_DONE[choice] });
  if (!settled.ok) return { ok: false, message: lateAnswerNotice(registry.get(id) ?? record) };
  if (choice === "dismiss") return { ok: true, message: "Dismissed." };
  const message = readDoneCard(dir, id)?.message;
  try {
    queueIncoming(dir, continueText(id, project ?? "", sessionId), now, {
      // The chat's reply answers the card, in the topic the card is in.
      ...(message === undefined ? {} : { chatId: message.chatId, messageId: message.messageId, threadId: message.threadId }),
    });
  } catch {
    return { ok: false, message: "Continue could not be handed to the assistant chat. Write to it instead." };
  }
  return { ok: true, message: "Continuing." };
}

export interface DoneFlushDeps {
  readonly bot: BotApi;
  readonly telegram: Pick<AssistantTelegramConfig, "chatId" | "topicName">;
  readonly registry: RequestRegistry;
  readonly dir?: string;
  readonly now?: () => number;
  readonly onEvent?: TelegramEventSink;
}

function closedText(posted: string, record: RequestRecord, correction?: string): string {
  if (correction !== undefined) return `${posted}\n<b>${escapeHtml(correction)}</b>`;
  const closure = registryClosure(record);
  if (closure === undefined) return posted;
  const why = record.state === "withdrawn" ? `: ${escapeHtml(closure.closing)}` : "";
  return `${posted}\n<b>${escapeHtml(closure.label)}</b>${why}`;
}

const continued = (record: RequestRecord): boolean => record.state === "answered" && record.history.at(-1)?.reason === CHOICE_DONE.continue;

function readNotContinued(dir: string | undefined, id: string): string | undefined {
  const read = readConfigFile(notContinuedFile(dir, id));
  return read.ok && read.text.trim() !== "" ? read.text.trim() : undefined;
}

/**
 * The assistant process's step for the done cards, once per poll: post the new ones, close the ones settled on any
 * surface, expire the old ones. Built once per process: it holds the retry waits, and what a card file could not be
 * brought up to (a full or read-only disk), so a message already in Telegram is never sent again for it. `disk`: test seam.
 */
export function createDoneCardPublisher(disk: { write: typeof writeCard; remove: typeof removeCard } = { write: writeCard, remove: removeCard }): { flush(deps: DoneFlushDeps): Promise<void> } {
  /** No post before this time: Telegram asked to wait, or could not be reached. */
  let postAfter = 0;
  let postFailures = 0;
  const closing = new Map<string, { attempts: number; after: number }>();
  /** Cards whose file could not be written: this is how they really stand. */
  const unsaved = new Map<string, DoneCard>();
  /** Cards that are done with but whose file could not be deleted. */
  const undeleted = new Set<string>();

  const save = (dir: string | undefined, card: DoneCard): void => {
    try {
      disk.write(dir, card);
      unsaved.delete(card.id);
    } catch {
      unsaved.set(card.id, card);
    }
  };
  const drop = (dir: string | undefined, id: string): void => {
    unsaved.delete(id);
    closing.delete(id);
    if (disk.remove(dir, id)) undeleted.delete(id);
    else undeleted.add(id);
  };

  /** False when Telegram could not take the message now: the later cards wait too, so they keep their order. */
  const post = async (deps: DoneFlushDeps, card: DoneCard, now: number): Promise<boolean> => {
    const { dir, registry, telegram } = deps;
    registry.refresh();
    let record = registry.get(card.id);
    if (record === undefined) {
      // Only a session's newest result can be continued: an older card of it closes.
      for (const older of registry.list({ state: "open" })) {
        if (card.sessionId === undefined || !isDoneRecord(older) || older.source.sessionId !== card.sessionId) continue;
        registry.settle(older.id, "withdrawn", { by: "keryx", where: "keryx", reason: "the session has a newer result" });
      }
      record = openRecord(registry, card);
    }
    const text = renderDoneCard(card);
    const open = record.state === "open";
    let sent: { messageId: number; threadId: number };
    try {
      sent = await sendToAssistantTopic(
        { bot: deps.bot, telegram, ...(dir === undefined ? {} : { dir }) },
        // Closed before it was posted (answered in Keryx Desktop, or a newer result): the owner still gets the message.
        open ? { text, parseMode: "HTML", inlineKeyboard: [...keyboard(card), ...hubTopicRow(dir, card.sessionId)] } : { text: closedText(text, record), parseMode: "HTML" },
      );
    } catch (error) {
      deps.onEvent?.("done-card-failed", card.id);
      if (isBotApiError(error) && error.kind === "rejected") {
        // No retry fixes a refusal: the request closes, so no surface waits on a card that never came.
        registry.settle(card.id, "withdrawn", { by: "keryx", where: "keryx", reason: "Telegram refused the message" });
        drop(dir, card.id);
        return true;
      }
      postFailures += 1;
      const wait = isBotApiError(error) && error.kind === "rate-limited" ? Math.max(1, error.retryAfterSec ?? 1) * 1000 : RETRY_BASE_MS * 2 ** (postFailures - 1);
      postAfter = now + Math.min(wait, RETRY_MAX_MS);
      return false;
    }
    postFailures = 0;
    if (!open) drop(dir, card.id);
    else {
      save(dir, { ...card, message: { chatId: telegram.chatId, threadId: sent.threadId, messageId: sent.messageId, text } });
    }
    return true;
  };

  /** `correction`: what replaces "Continued" once its send was refused. */
  const close = async (deps: DoneFlushDeps, card: DoneCard, message: DoneMessage, record: RequestRecord, now: number, correction?: string): Promise<void> => {
    const failed = closing.get(card.id);
    if (failed !== undefined && failed.after > now) return;
    try {
      // No keyboard in the edit: the buttons go.
      await deps.bot.editMessageText({ chatId: message.chatId, messageId: message.messageId, text: closedText(message.text, record, correction), parseMode: "HTML" });
    } catch (error) {
      if (!isNotModified(error)) {
        deps.onEvent?.("done-card-edit-failed", card.id);
        if (isBotApiError(error) && error.kind === "rate-limited") {
          // Telegram named the wait: not a failed attempt, so a long limit never leaves the buttons for good.
          closing.set(card.id, { attempts: failed?.attempts ?? 0, after: now + Math.min(Math.max(1, error.retryAfterSec ?? 1) * 1000, RETRY_MAX_MS) });
          return;
        }
        const attempts = (failed?.attempts ?? 0) + 1;
        if (!(isBotApiError(error) && error.kind === "rejected") && attempts < MAX_CLOSE_ATTEMPTS) {
          closing.set(card.id, { attempts, after: now + RETRY_BASE_MS * 2 ** (attempts - 1) });
          return;
        }
      }
    }
    closing.delete(card.id);
    if (correction === undefined && continued(record)) save(deps.dir, { ...card, closed: true });
    else drop(deps.dir, card.id);
  };

  return {
    async flush(deps) {
      const now = (deps.now ?? Date.now)();
      const { registry, dir } = deps;
      for (const card of [...unsaved.values()]) save(dir, card);
      for (const id of [...undeleted]) drop(dir, id);
      const cards = listDoneCards(dir).filter((card) => !undeleted.has(card.id)).map((card) => unsaved.get(card.id) ?? card);
      if (cards.length === 0) return;
      let posting = postAfter <= now;
      for (const card of cards) {
        const old = isOld(card.at, now);
        if (card.message === undefined) {
          if (old) {
            if (registry.get(card.id) !== undefined) expire(registry, card.id);
            drop(dir, card.id);
            continue;
          }
          const hold = doneCardHold(dir, card.id);
          if (hold === "dropped") {
            // Its record is open when an earlier post failed.
            registry.settle(card.id, "withdrawn", { by: "keryx", where: "keryx", reason: "the errand's report says it" });
            drop(dir, card.id);
          } else if (posting && Math.min(hold ?? 0, Date.parse(card.at) + DONE_CARD_HOLD_MAX_MS) <= now) posting = await post(deps, card, now);
          continue;
        }
        registry.refresh();
        let record = registry.get(card.id);
        if (record?.state === "open" && old) record = expire(registry, card.id);
        if (record === undefined) {
          // The journal cannot be read now, or no longer holds the record: once old, nothing is left to wait for.
          if (old) drop(dir, card.id);
          continue;
        }
        if (record.state === "open") continue;
        const correction = continued(record) ? readNotContinued(dir, card.id) : undefined;
        if (card.closed !== true || correction !== undefined) await close(deps, card, card.message, record, now, correction);
        else if (!(now - Date.parse(record.history.at(-1)?.at ?? "") <= CONTINUE_WATCH_MS)) drop(dir, card.id);
      }
    },
  };
}
