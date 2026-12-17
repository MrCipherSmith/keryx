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

const HEADER: Record<MirrorKind, string> = { you: "You, in the app", assistant: "Assistant", note: "" };

/** One entry as Telegram messages: a bold speaker line, the text formatted as a session's replies are. */
export function renderMirror(entry: MirrorEntry): Array<{ text: string; parseMode?: "HTML" }> {
  const all = formatReply(entry.text, 3500);
  const parts = all.length > PARTS_MAX ? [...all.slice(0, PARTS_MAX), "… the rest is in the app."] : all;
  return parts.map((part, index) => {
    const header = index === 0 && HEADER[entry.kind] !== "" ? HEADER[entry.kind] : "";
    // The operator's own words are shown as written; only the reply is read as markdown.
    const body = entry.kind === "assistant" ? renderTelegramHtml(part) : escapeHtml(part);
    const html = header === "" ? body : `<b>${header}</b>\n${body}`;
    return checkTelegramHtml(html).ok ? { text: html, parseMode: "HTML" } : { text: header === "" ? part : `${header}\n${part}` };
  });
}
