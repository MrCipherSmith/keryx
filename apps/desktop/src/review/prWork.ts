import type { DeskReviewOptions } from "../../../../src/review/desk-run-options";
import type { ManagedReviewTarget } from "../../../../src/review/review-state-id";
import { boundSessionIndex, boundSessions, sessionFlags, subjectKey, type SessionInfo, type SessionSubject } from "../acp/types";
import { byUpdatedDesc, STATUS_LABEL, takesWork } from "../flows/model";
import type { FlowCard } from "../platform/commands";
import type { ReviewSessionMode } from "../session/useAcpSession";
import { REVIEW_SESSION_BUSY } from "./reviewTurn";
import type { ReviewCard } from "./types";

/** Where "Open in session" goes: the newest bound session, a new bound one, or the named session. */
export type SubjectSessionTarget = "latest" | "new" | string;

/** The Subject of a PR card on the board of `repo` (`owner/name`). */
export function prSubject(card: Pick<ReviewCard, "number" | "url">, repo: string, repositoryId?: string): SessionSubject {
  return { kind: "pr", repo, number: card.number, url: card.url, ...(repositoryId ? { repositoryId } : {}) };
}

export { boundSessions };

/**
 * The sessions Desktop shows: the stored list plus the bindings still waiting for keryx to store a new
 * session (it lists one only after its first save). A pending binding wins over a stored flag set
 * without a subject, so the card shows the session it just opened.
 */
export function withPendingSubjects(sessions: readonly SessionInfo[], pending: ReadonlyMap<string, SessionSubject>): SessionInfo[] {
  if (!pending.size) return [...sessions];
  const seen = new Set<string>();
  const merged = sessions.map(s => {
    seen.add(s.sessionId);
    const subject = pending.get(s.sessionId);
    if (!subject || sessionFlags(s).subject) return s;
    return { ...s, _meta: { ...s._meta, keryx: { ...sessionFlags(s), subject } } };
  });
  const fresh = [...pending].filter(([id]) => !seen.has(id))
    .map(([sessionId, subject]): SessionInfo => ({ sessionId, cwd: "", title: null, updatedAt: null, _meta: { keryx: { subject } } }));
  return [...fresh, ...merged];
}

/** A PR URL as compared: no trailing slash, no case. */
const prUrlKey = (url: string) => url.replace(/\/$/, "").toLowerCase();

/** The Flows of a PR found through a prebuilt index of the project's Flows; see `prFlows`. */
export type PrFlowLookup = (card: Pick<ReviewCard, "url">, bound: readonly SessionInfo[]) => FlowCard[];

/**
 * The one rule for "which Flows belong to this PR", indexed once per Flow list: a Flow whose `prUrl` is the
 * PR (no trailing slash, no case), or the Flow of a session bound to it. Open Flows first, then done, then closed
 * ones, each newest first: closing stamps `updatedAt`, so by date alone a closed Flow would hide the open one.
 */
export function prFlowIndex(flows: readonly FlowCard[]): PrFlowLookup {
  const byUrl = new Map<string, FlowCard[]>();
  const byDir = new Map<string, FlowCard>();
  for (const flow of flows) {
    if (!byDir.has(flow.dir)) byDir.set(flow.dir, flow);
    if (!flow.prUrl) continue;
    const key = prUrlKey(flow.prUrl);
    const named = byUrl.get(key);
    if (named) named.push(flow);
    else byUrl.set(key, [flow]);
  }
  return (card, bound) => {
    const found = new Set(byUrl.get(prUrlKey(card.url)));
    for (const session of bound) {
      const dir = sessionFlags(session).flow;
      const flow = dir === undefined ? undefined : byDir.get(dir);
      if (flow) found.add(flow);
    }
    return [...found].sort((a, b) => settledRank(a) - settledRank(b) || byUpdatedDesc(a, b));
  };
}

/** 0 for a Flow still open, 1 for a done or unreadable one, 2 for a closed one. */
function settledRank(flow: FlowCard): number {
  if (!takesWork(flow)) return 2;
  return flow.status === "done" || flow.error ? 1 : 0;
}

/** The Flows of a PR: a Flow whose `prUrl` is the PR, or the Flow of a session bound to it, in `prFlowIndex` order. */
export function prFlows(card: Pick<ReviewCard, "url">, flows: readonly FlowCard[], bound: readonly SessionInfo[]): FlowCard[] {
  return prFlowIndex(flows)(card, bound);
}

/** The one rule for "which Flow to work on for this PR": the first of `prFlows` that is not closed, or none. */
export function prWorkFlow(card: Pick<ReviewCard, "url">, flows: readonly FlowCard[], bound: readonly SessionInfo[]): FlowCard | undefined {
  return prFlows(card, flows, bound).find(takesWork);
}

/** What the PR work rows look up, built once per sessions and Flows change instead of once per card. */
export interface PrWorkIndex {
  /** `boundSessions(sessions, subject)`. */
  sessions: (subject: SessionSubject) => readonly SessionInfo[];
  /** `prFlows(card, flows, bound)`. */
  flows: PrFlowLookup;
}

export function prWorkIndex(flows: readonly FlowCard[], sessions: readonly SessionInfo[]): PrWorkIndex {
  return { sessions: boundSessionIndex(sessions), flows: prFlowIndex(flows) };
}

/** The Flow's stage as the Flows board names it. */
export function flowStage(flow: Pick<FlowCard, "status" | "blocked">): string {
  if (flow.blocked || flow.status === "blocked") return STATUS_LABEL.blocked ?? "Blocked";
  return STATUS_LABEL[flow.status] ?? flow.status;
}

/**
 * The state the review slot names, from the card's local review; null when it has none. Stage 1
 * shows the state only: no round number and no behind count.
 */
export function reviewSlotState(badge: ReviewCard["localReview"]): string | null {
  if (!badge) return null;
  if (badge.awaitingAnswer) return "needs your answer";
  if (badge.publicationPending) return "publication pending";
  switch (badge.runState) {
    case "interrupted": return "interrupted";
    case "time_expired": return "time limit reached";
    case "queued": return "queued";
    case "running": case "cancelling": return "running";
    case "completed": return "ready";
    case "budget": return badge.ready ? "ready" : "stopped";
    case "partial": return "partial";
    case "failed": case "blocked": return "failed";
    case "cancelled": case "skipped": return "stopped";
    case "other-revision": return badge.active ? "running" : "outdated";
    default: break;
  }
  if (badge.active) return "running";
  if (badge.ready) return "ready";
  if (badge.outdated) return "outdated";
  return null;
}

export function sessionBadge(badge: ReviewCard["localReview"]): boolean {
  return badge?.source === "session" || badge?.runId?.includes("#") === true;
}

/** A held session may be idle after interrupting its turn. Other owners are still determined by the CLI lease. */
export function badgeWithSessionActivity(badge: ReviewCard["localReview"], mark?: { held: boolean; busy: boolean; waiting: boolean; running: number }): ReviewCard["localReview"] {
  if (!badge || !sessionBadge(badge) || !mark?.held ||
      (badge.runState !== "running" && badge.runState !== "interrupted" && badge.runState !== "other-revision")) return badge;
  const active = mark.busy || mark.waiting || mark.running > 0;
  const runState = active ? (badge.runState === "other-revision" ? badge.runState : "running") : "interrupted";
  return badge.runState === runState ? badge : { ...badge, active, runState };
}

/** The primary pull-request action updates a historical result on the current range, or opens existing work. */
export function prReviewAction(card: ReviewCard): "start" | "update" | "resume" | "answer" | "view" {
  const badge = card.localReview;
  if (badge?.runState === "interrupted") return "resume";
  if (badge?.awaitingAnswer) return "answer";
  if (card.state === "open" && badge?.outdated && !badge.active) return "update";
  return reviewSlotState(badge) ? "view" : "start";
}

/** The composer text "Create Flow" prefills: names the PR, never sent. */
export function flowPrompt(url: string): string {
  return `Create a Keryx flow for ${url} with flow-orchestrator.`;
}

/** The target `/review` opens with: the one typed, else the PR the session is bound to. */
export function reviewLaunchTarget(typed: string | undefined, subject: SessionSubject | undefined): string | undefined {
  if (typed?.trim()) return typed;
  return subject?.kind === "pr" ? subject.url : typed;
}

/**
 * How long a "Create Flow" request waits for its package: 15 minutes from the press. The prompt is only
 * prefilled, so the window covers sending it and the orchestrator creating the package early in its turn;
 * a package that appears later (another window, the CLI, the Issues board) is not linked.
 */
export const FLOW_LINK_WINDOW_MS = 15 * 60_000;

/** "Create Flow" waiting for its package: the session that was asked, the packages that existed then, and when it expires. */
export interface PendingFlowLink {
  sessionId: string;
  knownDirs: ReadonlySet<string>;
  /** Epoch ms; at or after it the request is dropped unlinked. */
  expiresAt: number;
}

/** A new flow package offered for linking to a PR-bound session ("Link Flow #<id>?"); written only on Link. */
export interface PrFlowOffer {
  sessionId: string;
  flow: FlowCard;
  /** Link was pressed and the write has not answered yet. */
  linking?: boolean;
  /** Why the last Link failed; Link can be pressed again. */
  error?: string;
}

/** One pass over the pending requests: those still waiting, and the links to offer. */
export interface FlowLinkPass {
  pending: PendingFlowLink[];
  links: Array<{ sessionId: string; dir: string }>;
}

/**
 * What to do with the pending "Create Flow" requests once the flow list changes. A package is offered for
 * linking (`links`; the user confirms it, nothing is written here) only when exactly one request is pending
 * and exactly one package appeared since it was recorded. Arrival alone cannot tell who made a package, so
 * the offer is a question, never a silent link; several new packages or several pending requests offer none
 * and end every request. An expired request, or one whose session already has a Flow, ends unlinked. A
 * package in `claimed` (already offered for a request) is never a candidate again.
 */
export function resolveFlowLinks(pending: readonly PendingFlowLink[], dirs: readonly string[],
  sessionFlow: (sessionId: string) => string | undefined, claimed: ReadonlySet<string>, now: number): FlowLinkPass {
  const live = pending.filter(entry => entry.expiresAt > now && !sessionFlow(entry.sessionId));
  const candidates = [...new Set(dirs)].filter(dir => !claimed.has(dir));
  const freshFor = (entry: PendingFlowLink) => candidates.filter(dir => !entry.knownDirs.has(dir));
  if (!live.some(entry => freshFor(entry).length)) return { pending: live, links: [] };
  const only = live.length === 1 ? live[0] : undefined;
  const fresh = only ? freshFor(only) : [];
  return { pending: [], links: only && fresh.length === 1 && fresh[0] ? [{ sessionId: only.sessionId, dir: fresh[0] }] : [] };
}

/** What "Open in session" needs from the app; injected so it can be tested without keryx. */
export interface SubjectSessionDeps {
  /** The sessions as Desktop shows them now, pending bindings included. */
  sessions: () => readonly SessionInfo[];
  loadSession: (id: string) => Promise<void>;
  /** A new session, shown; null when none could be started. */
  newSession: () => Promise<string | null>;
  /** Bind the new session to the subject (pending until keryx stores it). */
  bind: (id: string, subject: SessionSubject) => void;
  /** Prefill the composer of the shown session; never sends. */
  fill: (text: string, sessionId: string) => void;
  /** Whether `id` is the session shown now: the user may have switched elsewhere while it opened. */
  isShown: (id: string) => boolean;
}

/** The session "Open in session" resolved, and whether this call put its prompt into that session's composer. */
export interface SubjectOpen {
  sessionId: string;
  filled: boolean;
}

/**
 * Open the session for a Subject: the newest non-archived bound session for "latest", the named one, or a
 * new bound session for "new" or when none is bound. A new session gets `prompt` in its composer; an
 * existing one keeps its draft unless `prefillExisting` is set. The prompt goes in only when that session is
 * the one shown once it has opened: a switch made meanwhile keeps the other session's draft (`filled` false).
 * Resolves the opened session, or null.
 */
export async function openSubjectSession(deps: SubjectSessionDeps, subject: SessionSubject, target: SubjectSessionTarget,
  prompt: string, prefillExisting = false): Promise<SubjectOpen | null> {
  const bound = boundSessions(deps.sessions(), subject);
  const existing = target === "latest" ? bound[0]?.sessionId : target === "new" ? undefined : bound.find(s => s.sessionId === target)?.sessionId;
  if (existing) {
    await deps.loadSession(existing);
    return { sessionId: existing, filled: prefillExisting && fillShown(deps, existing, prompt) };
  }
  const id = await deps.newSession();
  if (!id) return null;
  deps.bind(id, subject);
  return { sessionId: id, filled: fillShown(deps, id, prompt) };
}

function fillShown(deps: SubjectSessionDeps, id: string, prompt: string): boolean {
  if (!deps.isShown(id)) return false;
  deps.fill(prompt, id);
  return true;
}

/**
 * `openSubjectSession` with one open per Subject at a time: a repeat call for the same Subject while an
 * open is in flight (a second press before `session/new` answers) gets that open's session, whatever its
 * target or prompt, so it cannot start a second bound session. Its own prompt was not filled (`filled` false).
 */
export function subjectOpener(): typeof openSubjectSession {
  const inFlight = new Map<string, Promise<SubjectOpen | null>>();
  return (deps, subject, target, prompt, prefillExisting = false) => {
    const key = subjectKey(subject);
    const running = inFlight.get(key);
    if (running) return running.then(open => open && { ...open, filled: false });
    const open = openSubjectSession(deps, subject, target, prompt, prefillExisting).finally(() => inFlight.delete(key));
    inFlight.set(key, open);
    return open;
  };
}

/** What sending a review turn needs from the window's session hook (`useAcpSession`). */
export interface ReviewTurnSession {
  sendManagedReviewPrompt?: (text: string, id: string, target: ManagedReviewTarget, deadline?: number, options?: DeskReviewOptions) => boolean;
  loadSession: (id: string, options?: { holdForCaller?: boolean }) => Promise<boolean>;
  newSession: () => Promise<string | null>;
  bindSubject: (id: string, subject: SessionSubject) => unknown;
  isShown: (id: string) => boolean;
  raiseMode: (id: string, mode: ReviewSessionMode) => Promise<boolean>;
  sendPrompt: (text: string, target?: string) => boolean;
  sendDeadlinePrompt?: (text: string, sessionId: string, deadline: number) => boolean;
  releaseHold: (id: string) => void;
}

/** Where a review's turn goes. */
export type ReviewTurnTarget =
  /** The session the user typed `/review` in: the turn goes there, in the mode the user chose. */
  | { owner: string }
  /**
   * A start from the board or the Reviews tab: the Subject's newest bound session, or a new one bound to it,
   * opened through `open` (App's `subjectOpener`) and raised to `mode` first.
   */
  | { subject: SessionSubject; mode: ReviewSessionMode; sessions: () => readonly SessionInfo[]; open: typeof openSubjectSession };

/**
 * Desktop Review v3, stage 1: send a review's turn (`turnFor` its session) and resolve the session it went
 * into. An existing bound session is loaded holding its free turn slot for the review (`holdForCaller`), so
 * Run results and queued prompts that waited for it go after the review's turn and cannot take the slot
 * while the mode switch is on its way; the hold ends however this ends. Throws when no session opened, and
 * REVIEW_SESSION_BUSY when the session refused the turn: nothing is queued.
 */
export async function sendReviewTurn(session: ReviewTurnSession, target: ReviewTurnTarget, turnFor: (sessionId: string) => string, deadline?: number, review?: ManagedReviewTarget, options?: DeskReviewOptions): Promise<string> {
  if ("owner" in target) return sendSessionReviewTurn(session, target.owner, turnFor(target.owner), deadline, review, options);
  /** The bound session the open loaded with its slot held for this turn. */
  let held: string | undefined;
  try {
    const opened = await target.open({
      sessions: target.sessions,
      loadSession: async id => {
        held = id;
        await session.loadSession(id, { holdForCaller: true });
      },
      newSession: () => session.newSession(),
      bind: (id, value) => void session.bindSubject(id, value),
      // The review is sent as a turn: no composer draft is touched.
      fill: () => {},
      isShown: id => session.isShown(id),
    }, target.subject, "latest", "");
    if (!opened) throw new Error("Could not open the review session.");
    // A session Desktop opened for the review runs unattended: Auto review mode → Auto permission mode, Manual → at
    // least Trust. A failed switch leaves the session's mode as it was and shows a notice; the review is still sent.
    await session.raiseMode(opened.sessionId, target.mode);
    return sendSessionReviewTurn(session, opened.sessionId, turnFor(opened.sessionId), deadline, review, options);
  } finally {
    // Sent: the review's turn took the slot, which ended the hold. Not sent: what waited for the slot goes now.
    if (held !== undefined) session.releaseHold(held);
  }
}

export function sendSessionReviewTurn(
  session: Pick<ReviewTurnSession, "sendPrompt" | "sendDeadlinePrompt" | "sendManagedReviewPrompt">, sessionId: string, text: string, deadline?: number, review?: ManagedReviewTarget, options?: DeskReviewOptions,
): string {
  // Refused (busy): the launch form stays where it was and shows why; nothing is queued.
  if (deadline !== undefined && !session.sendDeadlinePrompt) throw new Error("The selected Keryx CLI cannot enforce this review time limit.");
  const accepted = review && session.sendManagedReviewPrompt ? session.sendManagedReviewPrompt(text, sessionId, review, deadline, options)
    : deadline === undefined ? session.sendPrompt(text, sessionId) : session.sendDeadlinePrompt!(text, sessionId, deadline);
  if (!accepted) throw new Error(REVIEW_SESSION_BUSY);
  return sessionId;
}
