// keryx reports one Stop in up to three notes, and some notes in its own terms. The feed says each thing once, in plain
// words; the session's items stay as they came, because other readers (sendToProject) go by the notes' tags.

import type { Item } from "./reducer";
import { stopReasonNotice } from "./clientRules";

type Notice = Extract<Item, { kind: "notice" }>;

const STOPPED = stopReasonNotice("cancelled")?.text;
const OPEN_PLAN = /^Turn ending with open plan items \(/;

const isUserStop = (n: Notice) => n.system?.tag === "stopped" && /interrupted by user/i.test(n.text);
const isAppStop = (n: Notice) => !n.system && n.text === STOPPED;
/** What a Stop makes true by itself: an unfinished answer and an unfinished plan. */
const isStopDetail = (n: Notice) => (n.system?.tag === "interrupted output" && !/retry/.test(n.text)) || (n.system?.tag === "plan" && OPEN_PLAN.test(n.text));

const startsTurn = (item: Item) => item.kind === "user" || (item.kind === "block" && item.role === "user");

function plain(item: Item): Item {
  if (item.kind !== "notice" || item.system?.tag !== "plan" || !OPEN_PLAN.test(item.text)) return item;
  return { kind: "notice", id: item.id, level: "info", text: "The turn ended with unfinished plan steps." };
}

function mergeTurn(turn: readonly Item[]): Item[] {
  const stops = turn.filter((i): i is Notice => i.kind === "notice" && (isUserStop(i) || isAppStop(i) || i.system?.tag === "stopped"));
  const byUser = stops.some(isUserStop);
  // Another reason (another window took the session over) keeps its own words; only the bare "Stopped." after it goes.
  const kept = byUser ? stops[stops.length - 1] : stops.find((n) => !isAppStop(n));
  if (!kept) return turn.map(plain);
  return turn.flatMap((item): Item[] => {
    if (item === kept) return byUser ? [{ kind: "notice", id: item.id, level: "info", text: "Stopped by you" }] : [item];
    if (item.kind === "notice" && ((stops.includes(item) && (byUser || isAppStop(item))) || isStopDetail(item))) return [];
    return [plain(item)];
  });
}

/** `items` as the feed shows them: one line for a Stop, no internal terms. The same array when nothing changes. */
export function feedItems(items: Item[]): Item[] {
  if (!items.some((i) => i.kind === "notice")) return items;
  const out: Item[] = [];
  let turn: Item[] = [];
  for (const item of items) {
    if (startsTurn(item) && turn.length > 0) {
      out.push(...mergeTurn(turn));
      turn = [];
    }
    turn.push(item);
  }
  out.push(...mergeTurn(turn));
  return out.length === items.length && out.every((item, i) => item === items[i]) ? items : out;
}
