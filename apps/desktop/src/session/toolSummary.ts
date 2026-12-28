// One line for a run of tool calls ("Read 2 files, searched, ran 1 command"), so the feed reads as a conversation.

import type { ToolKind } from "../acp/types";
import { blockText, type Item } from "./reducer";
import { primaryInput } from "./toolInput";

type ToolItem = Extract<Item, { kind: "tool" }>;

/** keryx's own wording for a call the user refused, at the start of its result: a command's output cannot fake it later on. */
const REFUSED = /^(?:command|patch|subagent spawn|[\w.-]+) not approved by the user; not executed/;

const resultText = (item: Pick<ToolItem, "content">): string =>
  item.content.map((c) => (c.type === "content" ? blockText(c.content) : "")).join("").trim();

/** A subagent's call that ended because its turn was stopped: the first line keryx writes over the child's text. */
export function isStoppedSubagentCall(item: Pick<ToolItem, "status" | "content" | "rawOutput">): boolean {
  return item.status === "failed" && [resultText(item), item.rawOutput].some((t) => typeof t === "string" && /^status: Interrupted\b/.test(t.trim()));
}

/** The user said no to this call: nothing ran, so it is not a failure. */
export function isRejected(item: Pick<ToolItem, "status" | "content" | "rawOutput">): boolean {
  if (item.status !== "failed") return false;
  return REFUSED.test(resultText(item)) || (typeof item.rawOutput === "string" && REFUSED.test(item.rawOutput.trim()));
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const times = (verb: string, n: number) => (n === 1 ? verb : `${verb} ${n} times`);

const SAY: Record<ToolKind, (n: number) => string> = {
  read: (n) => `read ${plural(n, "file")}`,
  edit: (n) => `changed ${plural(n, "file")}`,
  delete: (n) => `deleted ${plural(n, "file")}`,
  move: (n) => `moved ${plural(n, "file")}`,
  search: (n) => times("searched", n),
  execute: (n) => `ran ${plural(n, "command")}`,
  fetch: (n) => `fetched ${plural(n, "page")}`,
  think: (n) => times("planned", n),
  switch_mode: (n) => times("switched mode", n),
  other: (n) => `used ${plural(n, "other tool")}`,
};
/** Counted by what they touched: one file read twice is one file. */
const BY_TARGET = new Set<ToolKind>(["read", "edit", "delete", "move", "fetch"]);

export interface ToolSummary {
  text: string;
  failed: number;
  rejected: number;
  /** The call running now, or the last one waiting to. */
  active: ToolItem | null;
}

export function summarizeTools(items: readonly ToolItem[]): ToolSummary {
  const groups = new Map<ToolKind, Set<string>>();
  let failed = 0;
  let rejected = 0;
  let active: ToolItem | null = null;
  for (const item of items) {
    if (item.status === "pending" || item.status === "in_progress") {
      active = item;
      continue;
    }
    if (isRejected(item)) {
      rejected += 1;
      continue;
    }
    if (item.status === "failed") failed += 1;
    const kind = Object.hasOwn(SAY, item.toolKind) ? item.toolKind : "other";
    const target = BY_TARGET.has(kind) ? primaryInput(item.rawInput)?.value : undefined;
    const seen = groups.get(kind) ?? new Set<string>();
    seen.add(target ?? `#${item.id}`);
    groups.set(kind, seen);
  }
  const text = [...groups].map(([kind, seen]) => SAY[kind](seen.size)).join(", ");
  return { text: text.charAt(0).toUpperCase() + text.slice(1), failed, rejected, active };
}
