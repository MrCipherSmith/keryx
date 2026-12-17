// How one mirrored chat line becomes Telegram messages (split out of chat-mailbox.ts, no behaviour change).

import { formatReply } from "../remote/format";
import { checkTelegramHtml, escapeHtml, renderTelegramHtml } from "../remote/format-html";

/** `you`: typed in the app. `assistant`: the chat's reply. `note`: keryx's own line. */
export type MirrorKind = "you" | "assistant" | "note";

export interface MirrorEntry {
  kind: MirrorKind;
  text: string;
  at: string;
}

/** Longer replies are cut with a note: the whole text is in the app. */
const PARTS_MAX = 5;

/** A reply longer than this keeps its first paragraphs visible and folds the rest (when it fits one message). */
const FOLD_FROM = 600;
/** The visible part ends at the first paragraph break after this many characters. */
const VISIBLE_MIN = 350;
/** Folding a tail shorter than this saves nothing. */
const TAIL_MIN = 250;
/** Below Telegram's 4096 so the tags added by folding never push the message over. */
const FOLDED_MAX = 4000;

const HEADER: Record<MirrorKind, string> = {
  you: "👤 <b>You</b> · in the app",
  // The bot's own name already says who speaks: the reply needs no header of its own.
  assistant: "",
  note: "",
};

/** Where a long reply is cut: a paragraph break outside a code fence, after the visible minimum. */
function foldPoint(text: string): number | undefined {
  let from = VISIBLE_MIN;
  for (;;) {
    const at = text.indexOf("\n\n", from);
    if (at < 0) return undefined;
    const fences = text.slice(0, at).split("```").length - 1;
    if (fences % 2 === 0) return at;
    from = at + 2;
  }
}

/** The reply as one message with a folded tail, or undefined when it does not suit (code in the tail, too long, invalid). */
function foldedReply(text: string): string | undefined {
  if (text.length < FOLD_FROM) return undefined;
  const at = foldPoint(text);
  if (at === undefined) return undefined;
  const tail = text.slice(at).trim();
  if (tail.length < TAIL_MIN) return undefined;
  const headHtml = renderTelegramHtml(text.slice(0, at).trim());
  const tailHtml = renderTelegramHtml(tail);
  // Entities cannot nest in a blockquote: code and quotes stay outside, so such a tail is not folded.
  if (/<pre|<blockquote/.test(tailHtml)) return undefined;
  const html = `${HEADER.assistant === "" ? "" : `${HEADER.assistant}\n`}${headHtml}\n<blockquote expandable>${tailHtml}</blockquote>`;
  return html.length <= FOLDED_MAX && checkTelegramHtml(html).ok ? html : undefined;
}

/** One entry as Telegram messages: an icon and a bold speaker line, the text formatted as a session's replies are. */
export function renderMirror(entry: MirrorEntry): Array<{ text: string; parseMode?: "HTML" }> {
  const all = formatReply(entry.text, 3500);
  if (entry.kind === "assistant" && all.length === 1) {
    const folded = foldedReply(entry.text);
    if (folded !== undefined) return [{ text: folded, parseMode: "HTML" }];
  }
  const parts = all.length > PARTS_MAX ? [...all.slice(0, PARTS_MAX), "… the rest is in the app."] : all;
  return parts.map((part, index) => {
    const header = index === 0 ? HEADER[entry.kind] : "";
    if (entry.kind === "note") {
      const html = `ℹ️ <i>${escapeHtml(part)}</i>`;
      return checkTelegramHtml(html).ok ? { text: html, parseMode: "HTML" } : { text: `ℹ️ ${part}` };
    }
    // The operator's own words are shown as written; only the reply is read as markdown.
    const body = entry.kind === "assistant" ? renderTelegramHtml(part) : escapeHtml(part);
    const html = header === "" ? body : `${header}\n${body}`;
    const plainHeader = header.replace(/<[^>]+>/g, "");
    return checkTelegramHtml(html).ok ? { text: html, parseMode: "HTML" } : { text: header === "" ? part : `${plainHeader}\n${part}` };
  });
}
