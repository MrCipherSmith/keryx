import type { AskUserRequest, AskUserResult, PermissionOutcome, PermissionRequest } from "../acp/types";
import { isChildPermissionParams } from "./children";

export interface PendingPermission {
  id: number;
  requestId?: string | number;
  sessionId: string;
  req: PermissionRequest;
  resolve: (o: PermissionOutcome) => void;
}
export interface PendingAsk {
  id: number;
  requestId?: string | number;
  sessionId: string;
  req: AskUserRequest;
  resolve: (r: AskUserResult) => void;
}

export type WaitingFor = "question" | "permission" | "questionAndPermission";

type Entry = ({ kind: "permission" } & PendingPermission) | ({ kind: "ask" } & PendingAsk);

/** keryx marks a question no turn waits on (`_meta.keryx.standing`). */
const isStanding = (ask: Pick<PendingAsk, "req">): boolean => ask.req._meta?.keryx?.standing === true;

const CANCELLED_PERMISSION: PermissionOutcome = { outcome: "cancelled" };
const CANCELLED_ASK: AskUserResult = { outcome: "cancelled" };

/**
 * keryx's permission and ask_user requests, queued on the session that sent them. Only the shown
 * session's are put on screen; every other session keeps its own until the user switches to it.
 * Each request is answered exactly once: by the user, or with "cancelled" when its turn ends, its
 * session is released or the connection goes.
 */
export class DialogQueue {
  private entries: Entry[] = [];
  private seq = 0;

  constructor(private readonly onChange: () => void = () => {}) {}

  permission(sessionId: string, req: PermissionRequest, requestId?: string | number): Promise<PermissionOutcome> {
    return new Promise((resolve) => this.push({ kind: "permission", id: ++this.seq, sessionId, req, resolve, ...(requestId === undefined ? {} : { requestId }) }));
  }

  ask(sessionId: string, req: AskUserRequest, requestId?: string | number): Promise<AskUserResult> {
    return new Promise((resolve) => this.push({ kind: "ask", id: ++this.seq, sessionId, req, resolve, ...(requestId === undefined ? {} : { requestId }) }));
  }

  /** The session's dialogs in arrival order; a standing question comes after those a turn waits on. */
  forSession(sessionId: string | null): { permissions: PendingPermission[]; asks: PendingAsk[] } {
    const permissions: PendingPermission[] = [];
    const asks: PendingAsk[] = [];
    for (const e of this.entries) {
      if (e.sessionId !== sessionId) continue;
      if (e.kind === "permission") permissions.push(e);
      else asks.push(e);
    }
    asks.sort((a, b) => Number(isStanding(a)) - Number(isStanding(b)));
    return { permissions, asks };
  }

  /** The keryx request ids behind the session's open dialogs (as strings), for a catch-up after an attach or a load. */
  requestIds(sessionId: string): string[] {
    const ids: string[] = [];
    for (const e of this.entries) if (e.sessionId === sessionId && e.requestId !== undefined) ids.push(String(e.requestId));
    return ids;
  }

  /** Whether the keryx request `requestId` has an open dialog already. */
  holds(requestId: string | number): boolean {
    return this.entries.some((e) => e.requestId !== undefined && String(e.requestId) === String(requestId));
  }

  /** Sessions with at least one dialog waiting for the user. */
  waiting(): Map<string, WaitingFor> {
    const reasons = new Map<string, WaitingFor>();
    for (const entry of this.entries) {
      const reason = entry.kind === "ask" ? "question" : "permission";
      const previous = reasons.get(entry.sessionId);
      reasons.set(entry.sessionId, previous && previous !== reason ? "questionAndPermission" : reason);
    }
    return reasons;
  }

  answerPermission(p: PendingPermission, outcome: PermissionOutcome): void {
    this.settle(p.id, outcome);
  }

  answerAsk(a: PendingAsk, result: AskUserResult): void {
    this.settle(a.id, result);
  }

  /** Cancel every dialog of one session: keryx released it. */
  dropSession(sessionId: string): void {
    this.drop((e) => e.sessionId === sessionId);
  }

  /**
   * A turn of the session ended or was stopped: cancel the dialogs that turn asked. A managed child's
   * permission request is not the turn's (the child works in the background, child channel §2.4): it stays
   * until it is answered, keryx withdraws it, or keryx releases the session. So does a standing question.
   */
  dropTurn(sessionId: string): void {
    this.drop((e) => e.sessionId === sessionId && !(e.kind === "permission" ? isChildPermissionParams(e.req) : isStanding(e)));
  }

  dropRequest(sessionId: string, requestId: string): void {
    this.drop((e) => e.sessionId === sessionId && e.requestId === requestId);
  }

  /** keryx withdrew one request it sent (`$/cancel_request`): the dialog it raised, whichever session holds it. */
  dropRequestId(requestId: string | number): void {
    this.drop((e) => e.requestId !== undefined && String(e.requestId) === String(requestId));
  }

  /** Cancel every dialog: the connection is gone. */
  dropAll(): void {
    this.drop(() => true);
  }

  private push(e: Entry): void {
    this.entries = [...this.entries, e];
    this.onChange();
  }

  private settle(id: number, value: PermissionOutcome | AskUserResult): void {
    const e = this.entries.find((x) => x.id === id);
    if (!e) return; // already answered or dropped
    this.entries = this.entries.filter((x) => x !== e);
    if (e.kind === "permission") e.resolve(value as PermissionOutcome);
    else e.resolve(value as AskUserResult);
    this.onChange();
  }

  private drop(match: (e: Entry) => boolean): void {
    const gone = this.entries.filter(match);
    if (gone.length === 0) return;
    this.entries = this.entries.filter((e) => !match(e));
    for (const e of gone) {
      if (e.kind === "permission") e.resolve(CANCELLED_PERMISSION);
      else e.resolve(CANCELLED_ASK);
    }
    this.onChange();
  }
}
