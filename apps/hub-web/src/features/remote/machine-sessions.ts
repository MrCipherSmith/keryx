import type { Control } from "../../api/remote";

type Session = Control["SessionRecord"];

/** Order of the sessions a machine card lists; closed ones are not listed, they are folded away. */
const rank: Record<Exclude<Session["state"], "closed">, number> = {
  "recovery-required": 0,
  busy: 1,
  idle: 2,
  paused: 3,
  opening: 4,
};

/**
 * Splits a machine's sessions into those listed on the card and those folded under it.
 * Only a closed session is folded. A session record carries no timestamp, so how long a
 * session has been opening is unknown: it stays listed, after every other state.
 */
export function groupMachineSessions(sessions: Session[]) {
  const current: Session[] = [];
  const closed: Session[] = [];
  for (const session of sessions)
    (session.state === "closed" ? closed : current).push(session);
  const order = (session: Session) =>
    session.state === "closed" ? 0 : rank[session.state];
  current.sort((a, b) => order(a) - order(b));
  return { current, closed };
}

/** A readable form of an actor id: its kind prefix and the first characters of the rest. */
export function shortActorId(actorId: string): string {
  const split = actorId.indexOf(":") + 1;
  const rest = actorId.slice(split);
  return rest.length > 16 ? actorId.slice(0, split) + rest.slice(0, 8) + "…" : actorId;
}
