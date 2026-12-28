import { parseAttachmentTag, type TaggedAttachment } from "../../../../src/assistant/attachment-tag";

/** Where a user turn came from, read off the machine prefixes the Telegram bridge puts in front of the text the model receives. */
export interface TelegramOrigin {
  /** The project topic's name; absent for the machine (assistant) topic. */
  topic?: string;
  voice: boolean;
  /** The operator forwarded it: somebody else wrote the text. */
  forwarded?: true;
  /** The files sent with it, saved on this machine. */
  files?: readonly TaggedAttachment[];
  /** The message with its prefixes removed. */
  text: string;
}

const TOPIC = /^\[Telegram, project topic "(.+?)" — [^\]]*\]\s*/;
const VOICE = /^\[Voice note from Telegram, transcribed\.[^\]]*\]\s*/;
// `FORWARDED_TAG` in src/assistant/forwarded-tag.ts.
const FORWARDED = /^\[Forwarded in Telegram: [^\]]*\]\s*/;

/** `undefined` when the text carries no prefix, so it renders as typed. The model keeps the full text; only the display strips it. */
export function parseTelegramOrigin(raw: string): TelegramOrigin | undefined {
  let rest = raw;
  const topicMatch = TOPIC.exec(rest);
  if (topicMatch) rest = rest.slice(topicMatch[0].length);
  const voiceMatch = VOICE.exec(rest);
  if (voiceMatch) rest = rest.slice(voiceMatch[0].length);
  const attached = parseAttachmentTag(rest);
  if (attached) rest = attached.rest;
  const forwardedMatch = FORWARDED.exec(rest);
  if (forwardedMatch) rest = rest.slice(forwardedMatch[0].length);
  if (!topicMatch && !voiceMatch && !attached && !forwardedMatch) return undefined;
  return { ...(topicMatch ? { topic: topicMatch[1]! } : {}), voice: Boolean(voiceMatch), ...(attached ? { files: attached.files } : {}), ...(forwardedMatch ? { forwarded: true as const } : {}), text: rest };
}

const FILE_LABELS = { photo: "Photo", file: "File", video: "Video", animation: "GIF", sticker: "Sticker" } as const;

/** One file as the message shows it: "Photo", "File: report.pdf". */
export function telegramFileLabel(file: TaggedAttachment): string {
  return file.name === undefined ? FILE_LABELS[file.kind] : `${FILE_LABELS[file.kind]}: ${file.name}`;
}
