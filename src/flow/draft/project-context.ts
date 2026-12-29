// What the project already knows about an idea, gathered for the agent when a draft starts: wiki sections, files and
// symbols from the code graph, memory entries and past flows. Deterministic and local; no model picks anything here.

import type { FlowSummaryResult, MetaprojectPort } from "../../harness/tool/metaproject-port";

export type ContextPort = Pick<MetaprojectPort, "wikiAsk" | "graphFind" | "memorySearch" | "flowStatus">;

const PAGES = 5;
const FILES = 8;
const SYMBOLS = 5;
const ENTRIES = 3;
const FLOWS = 5;

const clip = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
};

/** Words of three letters or more, without the ends that differ between "schedule", "schedules" and "scheduled". */
function stems(text: string): Set<string> {
  return new Set((text.toLowerCase().match(/[\p{L}\d]{3,}/gu) ?? []).map((word) => word.replace(/(?:ing|ed|es|s|d|e)$/, "")).filter((word) => word.length >= 3));
}

/**
 * The project's answer to `look`, as text for the agent. Every source is named with what it gave or why it gave nothing:
 * an index that was never built is not the same as an idea nobody had.
 */
export async function projectContext(port: ContextPort, look: string): Promise<string> {
  const parts = await Promise.all([
    part("Wiki, under .metaproject/wiki (read_wiki takes these paths)", port.wikiAsk && (async () => {
      const found = await port.wikiAsk!({ question: look, k: PAGES });
      const pages = found.citations.filter((entry) => entry.source === "wiki");
      return {
        rows: pages.map((entry) => `${entry.path.replace(/^wiki\//, "")} ${entry.title}: ${clip(entry.excerpt, 240)}`),
        why: found.error ?? found.reason,
      };
    })),
    part("Code graph", port.graphFind && (async () => {
      const found = await port.graphFind!({ query: look });
      return {
        rows: [
          ...found.files.slice(0, FILES).map((file) => `${file.path} (matched ${file.matched.join(", ")}; ${file.dependents} dependents)`),
          ...found.symbols.slice(0, SYMBOLS).map((symbol) => `${symbol.path}:${symbol.startLine} ${symbol.kind} ${symbol.name}`),
        ],
        why: found.error ?? [found.reason, ...found.nextActions].join(" Next: "),
        note: found.staleness?.status === "stale" ? "older than the code, refresh it with keryx gdgraph build" : undefined,
      };
    })),
    part("Memory", async () => {
      const found = await port.memorySearch({ query: look });
      return {
        rows: found.hits.slice(0, ENTRIES).map((hit) =>
          `.metaproject/memory/${hit.path} ${hit.title}${hit.status === undefined ? "" : ` [${hit.status}]`}${hit.excerpt === undefined ? "" : `: ${clip(hit.excerpt, 160)}`}`),
        why: found.error,
      };
    }),
    part("Past flows", port.flowStatus && (async () => {
      const found = await port.flowStatus!({});
      return { rows: nearestFlows(found.flows, look).map((flow) => `${flow.id} [${flow.status}] ${flow.title}`), why: found.error };
    })),
  ]);
  return [`What the project knows about "${clip(look, 200)}" (ranked by words, so check before you rely on it):`, ...parts].join("\n\n");
}

/** Flows whose titles share words with `look`; a word that many titles have counts for less. */
function nearestFlows(flows: readonly FlowSummaryResult[], look: string): FlowSummaryResult[] {
  const wanted = stems(look);
  const titled = flows.map((flow) => ({ flow, words: [...stems(flow.title)].filter((word) => wanted.has(word)) }));
  const seen = new Map<string, number>();
  for (const { words } of titled) for (const word of words) seen.set(word, (seen.get(word) ?? 0) + 1);
  return titled
    .map(({ flow, words }) => ({ flow, score: words.reduce((sum, word) => sum + 1 / seen.get(word)!, 0) }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || b.flow.id.localeCompare(a.flow.id))
    .slice(0, FLOWS)
    .map((entry) => entry.flow);
}

interface Found {
  readonly rows: readonly string[];
  readonly why?: string | undefined;
  readonly note?: string | undefined;
}

/** One source. A source that fails says so and leaves the others alone. */
async function part(name: string, look: (() => Promise<Found>) | undefined): Promise<string> {
  let found: Found;
  try {
    found = look === undefined ? { rows: [], why: "not available here" } : await look();
  } catch (error) {
    found = { rows: [], why: error instanceof Error ? error.message : String(error) };
  }
  if (found.rows.length === 0) return `${name}: nothing found${found.why === undefined ? "" : `. ${found.why}`}`;
  return `${name}${found.note === undefined ? "" : ` (${found.note})`}:\n${found.rows.map((row) => `- ${row}`).join("\n")}`;
}
