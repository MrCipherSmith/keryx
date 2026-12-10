// What of a reply is read aloud, and in which pieces.
import type { Item } from "./reducer";

/** One synthesis call: long enough to sound continuous, short enough that the next one is ready in time. */
export const SPEECH_CHUNK_CHARS = 400;

/**
 * The text a turn ended on: the agent messages after its last tool call. A turn that ended on
 * anything else (a tool call, a command card) has no closing message to read.
 */
export function lastReply(items: readonly Item[]): string | null {
  const parts: string[] = [];
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!;
    if (item.kind === "agent") {
      parts.unshift(item.text);
      continue;
    }
    // Thoughts, notes and Run cards may trail the message; between two messages they end it.
    if ((item.kind === "thought" || item.kind === "notice" || item.kind === "terminalRun") && parts.length === 0) continue;
    break;
  }
  const text = parts.join("\n\n").trim();
  return text === "" ? null : text;
}

/** Markdown as someone would read it out: prose only, without code blocks, tables, links' addresses or markup. */
export function speakableLines(markdown: string): string[] {
  const lines: string[] = [];
  let fenced = false;
  for (const raw of markdown.split(/\r?\n/)) {
    if (/^\s*(```|~~~)/.test(raw)) {
      fenced = !fenced;
      continue;
    }
    if (fenced) continue;
    // Tables and rules carry no sentence.
    if (/^\s*\|/.test(raw) || /^\s*([-*_]\s*){3,}$/.test(raw)) continue;
    const line = raw
      .replace(/^\s*(>\s*)+/, "")
      .replace(/^\s*#{1,6}\s+/, "")
      .replace(/^\s*([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/, "")
      .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/<[^>\s][^>]*>/g, "")
      .replace(/\bhttps?:\/\/\S+/g, "")
      .replace(/`([^`]*)`/g, "$1")
      .replace(/(\*\*|__|~~)/g, "")
      .replace(/(^|[\s(])[*_]([^*_\s][^*_]*)[*_](?=$|[\s).,:;!?])/g, "$1$2")
      .replace(/\s+/g, " ")
      .trim();
    if (line !== "") lines.push(line);
  }
  return lines;
}

/**
 * Prose a reply must carry before it is worth a spoken recap. Below it the reply is read as it is: a recap of
 * two sentences is those two sentences, and a reply that is mostly code has nothing to retell.
 */
export const RECAP_MIN_PROSE_CHARS = 200;

/** Whether a reply is long enough to be retold rather than read. */
export function wantsRecap(markdown: string): boolean {
  return speakableLines(markdown).join(" ").length >= RECAP_MIN_PROSE_CHARS;
}

function sentences(line: string): string[] {
  const out: string[] = [];
  const end = /[.!?…]+["'»)\]]*\s+/g;
  let from = 0;
  for (let m = end.exec(line); m; m = end.exec(line)) {
    out.push(line.slice(from, m.index + m[0].length).trim());
    from = m.index + m[0].length;
  }
  if (from < line.length) out.push(line.slice(from).trim());
  return out.filter((s) => s !== "");
}

/** A sentence longer than one chunk is cut at spaces. */
function wrap(sentence: string, max: number): string[] {
  const out: string[] = [];
  let rest = sentence;
  while (rest.length > max) {
    const cut = rest.lastIndexOf(" ", max);
    const at = cut > 0 ? cut : max;
    out.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest !== "") out.push(rest);
  return out;
}

/**
 * A reply as the pieces to synthesize in order. The first piece is one sentence, so speech starts
 * as soon as that sentence is ready; the rest are packed up to `max` characters.
 */
export function speakableChunks(markdown: string, max = SPEECH_CHUNK_CHARS): string[] {
  const units = speakableLines(markdown).flatMap((line) => {
    // A heading or a list item without closing punctuation still ends there when spoken.
    const closed = /[.!?…:;]["'»)\]]*$/.test(line) ? line : `${line}.`;
    return sentences(closed).flatMap((s) => wrap(s, max));
  });
  const chunks: string[] = [];
  let current = "";
  for (const unit of units) {
    if (chunks.length === 0 && current === "") {
      chunks.push(unit);
      continue;
    }
    if (current !== "" && current.length + 1 + unit.length > max) {
      chunks.push(current);
      current = "";
    }
    current = current === "" ? unit : `${current} ${unit}`;
  }
  if (current !== "") chunks.push(current);
  return chunks;
}

/** Dictated text joins what is already typed, on the same line. */
export function appendDictation(draft: string, spoken: string): string {
  const text = spoken.trim();
  if (text === "") return draft;
  if (draft === "" || /\s$/.test(draft)) return draft + text;
  return `${draft} ${text}`;
}
