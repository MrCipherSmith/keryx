// Where a piece of work began. A session's permission mode is a grant its operator gave to what they type
// themselves; work that began with a message from outside (a Telegram topic, a shared Team Hub session) asks
// before every gated action, whatever the mode. That holds to the end of the work: a child agent it starts or
// messages, the child's later turns, the turn that answers the child, and a nested shell.
//
// The origin belongs to a turn, never to a session: turns of both kinds run in one session.

/** `unknown`: a record that does not say. It asks, as remote work does. */
export type WorkOrigin = "session" | "telegram" | "hub" | "unknown";

/** The origin of the turn a tool runs in, handed to the tool with the call. */
export interface WorkOriginRef {
  current(): WorkOrigin;
  /** The turn took over what work of `origin` produced. Only a turn nobody typed changes with it. */
  join(origin: WorkOrigin): void;
}

/** From weakest to strongest: telling where asking work came from matters for how long its questions wait. */
const RANK: readonly WorkOrigin[] = ["session", "unknown", "hub", "telegram"];

/** The origin of work with several: any that asks makes the whole ask. */
export function joinOrigins(...origins: readonly WorkOrigin[]): WorkOrigin {
  return origins.reduce<WorkOrigin>((held, next) => (RANK.indexOf(next) > RANK.indexOf(held) ? next : held), "session");
}

/** Whether work of `origin` asks before every gated action instead of using the session's permission mode. */
export function alwaysAsks(origin: WorkOrigin): boolean {
  return origin !== "session";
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

/** An origin read back from a file; anything not understood is `unknown`. */
export function storedOrigin(value: unknown): WorkOrigin {
  return RANK.find((origin) => origin === value) ?? "unknown";
}
