// Project work through the apps attached to the assistant service (ADR-0002, slice 5).
//
// The chat has one connection to the service, and several apps may be attached to that. One of them at a time, the
// PROJECT APP, does what `_keryx/assistant/send_to_project` asks: the first app that declared it can and opened the chat,
// until it leaves; then the next. Its sessions are its own, so a later ask, stop or model switch reaches the app that has
// them. The chat is told what this one app declared, never a union of several.
//
// Each request goes to that app only and once. An app that leaves before it answers leaves the outcome unknown: it is
// answered so, and never sent again. A withdrawn request stays with its app until it is answered, so a late answer is
// reported. A project's reply counts only from the app that took the text; when that app leaves first, the chat hears
// that this app brings none, and looks for it in the session's own files (`assistant-reply-recovery.ts`).

import path from "node:path";
import { sanitizeForDisplay } from "../lib/project-registry";
import { ASSISTANT_PROJECT_REPLIES_CAPABILITY, PROJECT_REPLY_WAITS_MAX } from "./assistant-project-replies";
import type { ServiceFrame } from "./assistant-service";
import { ASSISTANT_SESSION_CONTROL_CAPABILITY } from "./assistant-session-control";
import {
  ASSISTANT_SEND_TARGET_SESSION_CAPABILITY,
  ASSISTANT_SEND_TO_PROJECT_ANSWER_MS,
  ASSISTANT_SEND_TO_PROJECT_CAPABILITY,
  ASSISTANT_SET_SESSION_MODEL_CAPABILITY,
  OUTCOME_UNKNOWN_CODE,
} from "./assistant-tools";
import { KERYX_ACP_EXTENSION_METHODS } from "./profile";
import { ACP_CANCEL_REQUEST_METHOD } from "./protocol";

/** What an app's `initialize` says about project sends; nothing else of it reaches the chat (ADR-0002, decision 6). */
const PROJECT_FLAGS = [
  ASSISTANT_SEND_TO_PROJECT_CAPABILITY,
  ASSISTANT_PROJECT_REPLIES_CAPABILITY,
  ASSISTANT_SET_SESSION_MODEL_CAPABILITY,
  ASSISTANT_SESSION_CONTROL_CAPABILITY,
  ASSISTANT_SEND_TARGET_SESSION_CAPABILITY,
  ASSISTANT_SEND_TO_PROJECT_ANSWER_MS,
] as const;

export type ProjectFlags = Readonly<Record<string, unknown>>;

const APP_LEFT = "Keryx Desktop was closed before it answered; whether this was carried out is unknown";
const REPLY_APP_LEFT = "Keryx Desktop, which ran the session, was closed first";
const NO_APP = "closed: Keryx Desktop was closed before it got the request";

interface AttachedProjectApp {
  flags?: ProjectFlags;
  /** It opened the chat once; opening it again (another view of the app) changes nothing here. */
  opened: boolean;
  /** Its last project list, as it sent it. */
  projects?: Record<string, unknown>;
}

type RequestKind = "send" | "stop" | "model" | "ask";

interface OpenRequest {
  readonly app: number;
  readonly kind: RequestKind;
  readonly project: string;
  /** It carries a text whose turn may be answered with a reply. */
  readonly text: boolean;
  /** Its reply came before its answer. */
  replied?: boolean;
  /** The chat process that asked has ended: the owner is told how it went, there is nobody else to tell. */
  orphan?: boolean;
}

export interface ProjectAppsPort {
  /** To the chat process, or nowhere while there is none. */
  readonly toChild: (frame: ServiceFrame) => void;
  /** Runs once a chat process has the session open, now when one has. */
  readonly whenReady: (work: () => void) => void;
  readonly toApp: (no: number, frame: ServiceFrame) => void;
  readonly tellOwner: (text: string) => void;
  readonly onEvent?: (kind: string, detail: string) => void;
}

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const kindOf = (params: Record<string, unknown>): RequestKind =>
  params["ask"] === true ? "ask" : params["stop"] === true ? "stop" : params["setModel"] === true ? "model" : "send";

/** What was under way, by kind, as the owner reads it. An ask only reads, so it is never told. */
const DOING = { send: "giving work to", stop: "stopping work in", model: "switching the model in" } as const;

/** What answer `frame` says was done; "unknown" when it does not say, undefined when nothing was. */
function doneBy({ kind, text }: OpenRequest, frame: ServiceFrame): string | undefined {
  if (frame.error !== undefined) return frame.error.code === OUTCOME_UNKNOWN_CODE ? "unknown" : undefined;
  const answer = record(frame.result);
  if (answer["opened"] === false) return undefined;
  if (answer["opened"] !== true) return "unknown";
  if (kind === "model") {
    const applied = record(answer["model"])["applied"];
    return applied === true ? "The model was switched" : applied === false ? undefined : "unknown";
  }
  const arrived = text && answer["sent"] !== false;
  if (kind !== "stop") return arrived ? "The text reached its session" : undefined;
  const stopped = record(answer["stop"])["stopped"];
  if (typeof stopped !== "boolean") return "unknown";
  if (!stopped) return arrived ? "No turn was running there, and the text reached its session" : undefined;
  return !text ? "The running turn was stopped" : arrived ? "The running turn was stopped and the text reached its session" : "The running turn was stopped, but the text did not reach its session";
}

export class ProjectApps {
  /** In the order they attached. */
  private readonly apps = new Map<number, AttachedProjectApp>();
  private current: number | undefined;
  private readonly open = new Map<string, OpenRequest>();
  /** Texts a session took, whose reply is still to come, by request id. Kept across a chat process's restart. */
  private readonly awaited = new Map<string, { readonly app: number; readonly projectSessionId?: string }>();
  /** The project list the chat is given: the project app's, or the last any app stated. */
  private projects: Record<string, unknown> | undefined;
  private stopped = false;

  constructor(private readonly port: ProjectAppsPort) {}

  attached(no: number): void {
    this.apps.set(no, { opened: false });
  }

  /** What the project app declared, for the chat process's `initialize`; none without such an app. */
  capabilities(): ProjectFlags {
    return (this.current === undefined ? undefined : this.apps.get(this.current)?.flags) ?? {};
  }

  /** `initialize` of app `no`. Another view of the same app sends it again. */
  initialized(no: number, params: unknown): void {
    const app = this.apps.get(no);
    if (app === undefined) return;
    const keryx = record(record(record(record(params)["clientCapabilities"])["_meta"])["keryx"]);
    const before = JSON.stringify(app.flags);
    if (keryx[ASSISTANT_SEND_TO_PROJECT_CAPABILITY] === true) {
      app.flags = Object.fromEntries(PROJECT_FLAGS.filter((flag) => keryx[flag] !== undefined).map((flag) => [flag, keryx[flag]]));
    } else delete app.flags;
    this.choose(no === this.current && JSON.stringify(app.flags) !== before);
  }

  /** App `no` opened the chat. */
  opened(no: number): void {
    const app = this.apps.get(no);
    if (app === undefined) return;
    app.opened = true;
    this.choose();
  }

  /** `_keryx/assistant/desktop_projects` of app `no`. */
  statedProjects(no: number, params: Record<string, unknown>): void {
    const app = this.apps.get(no);
    if (app === undefined) return;
    app.projects = params;
    if (this.current === undefined || this.current === no) this.showProjects(params);
  }

  /** A new chat process is up; it lost the project list with the last one. */
  childReady(): void {
    if (this.projects !== undefined) this.showProjects(this.projects);
  }

  /** The chat process ended: what it asked for is withdrawn, and an answer that still comes goes to the owner. */
  childEnded(): void {
    for (const [id, request] of this.open) {
      request.orphan = true;
      this.port.toApp(request.app, { method: ACP_CANCEL_REQUEST_METHOD, params: { requestId: id } });
    }
  }

  /** The service stops: it hears no answer any more, so the owner is told that how the open requests end is unknown. */
  serviceStopping(): void {
    this.stopped = true;
    for (const request of this.open.values()) this.tellOwner(request, "unknown", "stopped");
    this.open.clear();
  }

  /** A `send_to_project` request of the chat. */
  request(frame: ServiceFrame): void {
    if (this.current === undefined || this.stopped) {
      this.port.toChild({ id: frame.id, result: { opened: false, reason: NO_APP } });
      return;
    }
    const params = record(frame.params);
    this.open.set(String(frame.id), {
      app: this.current,
      project: String(params["project"] ?? ""),
      text: typeof params["text"] === "string" && params["text"].trim() !== "",
      kind: kindOf(params),
    });
    this.port.toApp(this.current, frame);
  }

  /** The chat withdrew request `id`: false when it is none of these. It stays open for a late answer. */
  withdrawn(id: string): boolean {
    const request = this.open.get(id);
    if (request === undefined) return false;
    this.port.toApp(request.app, { method: ACP_CANCEL_REQUEST_METHOD, params: { requestId: id } });
    return true;
  }

  /** An answer from app `no`: false when it answers none of these requests. Another app's answer is dropped. */
  answered(no: number, frame: ServiceFrame): boolean {
    const id = String(frame.id);
    const request = this.open.get(id);
    if (request === undefined) return false;
    if (request.app !== no) return true;
    this.open.delete(id);
    if (request.orphan === true) {
      this.tellOwner(request, doneBy(request, frame));
      return true;
    }
    const answer = record(frame.result);
    const took = answer["opened"] === true && answer["sent"] !== false;
    if (took && request.text && request.replied !== true && this.apps.get(no)?.flags?.[ASSISTANT_PROJECT_REPLIES_CAPABILITY] === true) {
      this.awaited.set(id, { app: no, ...(typeof answer["sessionId"] === "string" ? { projectSessionId: answer["sessionId"] } : {}) });
      for (const oldest of this.awaited.keys()) {
        if (this.awaited.size <= PROJECT_REPLY_WAITS_MAX) break;
        this.awaited.delete(oldest);
      }
    }
    this.port.toChild(frame);
    return true;
  }

  /** `_keryx/assistant/project_reply` of app `no`: passed on only from the app that took the text. */
  replied(no: number, frame: ServiceFrame): void {
    const id = String(frame.params?.["requestId"]);
    const asked = this.open.get(id);
    if (asked?.app === no) asked.replied = true;
    else if (this.awaited.get(id)?.app === no) this.awaited.delete(id);
    else return;
    this.port.toChild(frame);
  }

  /** App `no` left. */
  left(no: number): void {
    if (!this.apps.delete(no)) return;
    for (const [id, request] of this.open) {
      if (request.app !== no) continue;
      this.open.delete(id);
      if (request.orphan === true) this.tellOwner(request, "unknown");
      else this.port.toChild({ id, error: { code: OUTCOME_UNKNOWN_CODE, message: APP_LEFT } });
    }
    // While the service stops every app is let go: the sessions work on, and the next chat process looks for their replies.
    for (const [requestId, { app, projectSessionId }] of this.stopped ? [] : this.awaited) {
      if (app !== no) continue;
      this.awaited.delete(requestId);
      const params = { requestId, status: "closed", reason: REPLY_APP_LEFT, ...(projectSessionId === undefined ? {} : { projectSessionId }) };
      this.port.whenReady(() => this.port.toChild({ method: KERYX_ACP_EXTENSION_METHODS.assistantProjectReply, params }));
    }
    this.choose();
  }

  /** The current app keeps its place while it can do the work; else the first that can. The chat hears of a change. */
  private choose(changed = false): void {
    const can = (app: AttachedProjectApp | undefined): boolean => app?.flags !== undefined && app.opened;
    const next = this.current !== undefined && can(this.apps.get(this.current)) ? this.current : [...this.apps].find(([, app]) => can(app))?.[0];
    if (next === this.current && !changed) return;
    this.current = next;
    this.port.onEvent?.("project-app", next === undefined ? "none" : String(next));
    this.port.toChild({ method: KERYX_ACP_EXTENSION_METHODS.assistantProjectClient, params: { capabilities: next === undefined ? null : this.capabilities() } });
    const projects = next === undefined ? undefined : this.apps.get(next)?.projects;
    if (projects !== undefined) this.showProjects(projects);
  }

  private showProjects(params: Record<string, unknown>): void {
    this.projects = params;
    this.port.toChild({ method: KERYX_ACP_EXTENSION_METHODS.assistantDesktopProjects, params });
  }

  /** The chat process that asked is not there to hear how `request` ended: the owner is told what was `done`. */
  private tellOwner(request: OpenRequest, done: string | undefined, why: "restarted" | "stopped" = "restarted"): void {
    if (done === undefined || request.kind === "ask") return;
    const name = sanitizeForDisplay(path.basename(request.project) || request.project);
    const outcome = done === "unknown" ? "Whether that was carried out is unknown" : done;
    this.port.tellOwner(`⚠️ The assistant ${why} while it was ${DOING[request.kind]} ${name}. ${outcome}, so check ${name} before you ask for it again.`);
  }
}
