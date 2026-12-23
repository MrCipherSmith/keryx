// Where a piece of work began. A session's permission mode is a grant its operator gave to what they type
// themselves; work that began with a message from outside (a Telegram topic, a shared Team Hub session) asks
// before every gated action, whatever the mode. That holds to the end of the work: a child agent it starts or
// messages, the child's later turns, the turn that answers the child, and a nested shell.
//
// One message from outside is the owner's own instruction (owner decision, 2026-12-23): what an allowed user writes to the
// ASSISTANT in Telegram, `assistant`. Its work follows the session's mode, never past Trust, and what risks something
// (`assistant/owner-risk.ts`: deleting, pushing, credentials, what runs next, another agent) asks the owner in every mode.
// Text the owner only forwarded is somebody else's: it stays `telegram`.
//
// The origin belongs to a turn, never to a session: turns of both kinds run in one session.

import type { PermissionMode } from "../../../commands/permission-mode";

/** `unknown`: a record that does not say. It asks, as remote work does. */
export type WorkOrigin = "session" | "assistant" | "telegram" | "hub" | "unknown";

/** The origin of the turn a tool runs in, handed to the tool with the call. */
export interface WorkOriginRef {
  current(): WorkOrigin;
  /** The turn took over what work of `origin` produced. Only a turn nobody typed changes with it. */
  join(origin: WorkOrigin): void;
}

/**
 * From weakest to strongest: telling where asking work came from matters for how long its questions wait. Keryx Desktop
 * keeps the same list (`assistant_chat.rs`) and passes no other word on.
 */
export const WORK_ORIGINS: readonly WorkOrigin[] = ["session", "assistant", "unknown", "hub", "telegram"];

/** The origin of work with several: any that asks makes the whole ask. */
export function joinOrigins(...origins: readonly WorkOrigin[]): WorkOrigin {
  return origins.reduce<WorkOrigin>((held, next) => (WORK_ORIGINS.indexOf(next) > WORK_ORIGINS.indexOf(held) ? next : held), "session");
}

/** Whether work of `origin` asks before every gated action instead of using the session's permission mode. */
export function alwaysAsks(origin: WorkOrigin): boolean {
  return origin !== "session" && origin !== "assistant";
}

/** Whether work of `origin` began outside the app it runs in: its questions are bounded and shown where the owner is. */
export function beganOutside(origin: WorkOrigin): boolean {
  return origin !== "session";
}

/** Whether the owner began the work from their phone, and so may not be at the app to answer. */
export function beganInTelegram(origin: WorkOrigin): boolean {
  return origin === "telegram" || origin === "assistant";
}

/**
 * The permission mode work of `origin` runs in, given the session's own. The owner's message to the assistant never runs
 * past Trust: Auto is a grant for what is typed at the machine.
 */
export function modeForOrigin(origin: WorkOrigin, mode: PermissionMode): PermissionMode {
  if (alwaysAsks(origin)) return "ask";
  return origin === "assistant" && mode === "auto" ? "trust" : mode;
}

/**
 * Why work of `origin` may not start an unattended run in permission mode `mode`: nobody can be asked in one, so in
 * `trust` or `auto` it would act unasked. Undefined when it may, and when the host does not say where the turn began.
 */
export function unattendedOriginRefusal(origin: WorkOrigin | undefined, mode: string | undefined): string | undefined {
  if (origin === undefined || !alwaysAsks(origin) || mode === undefined || mode === "ask") return undefined;
  return (
    `an unattended run in ${mode} mode acts without asking, and work that began with a Telegram or Team Hub message asks before every action. ` +
    "Use permission mode ask, or tell the operator to do it in Keryx Desktop"
  );
}

/** What the card of an unattended run says when the owner's message to the assistant sets it up: nobody is asked in one. */
export function unattendedOriginNote(origin: WorkOrigin | undefined, mode: string | undefined): readonly string[] {
  if (origin !== "assistant" || mode === undefined || mode === "ask") return [];
  return [`asked for from Telegram: in ${mode} mode this run acts without asking you, also where your message itself would have asked`];
}

/** An origin read back from a file; anything not understood is `unknown`. */
export function storedOrigin(value: unknown): WorkOrigin {
  return WORK_ORIGINS.find((origin) => origin === value) ?? "unknown";
}
