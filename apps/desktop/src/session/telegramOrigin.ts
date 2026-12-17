/** Where a user turn came from, read off the machine prefixes the Telegram bridge puts in front of the text the model receives. */
export interface TelegramOrigin {
  /** The project topic's name; absent for the machine (assistant) topic. */
  topic?: string;
  voice: boolean;
  /** The message with its prefixes removed. */
  text: string;
}

const TOPIC = /^\[Telegram, project topic "(.+?)" — [^\]]*\]\s*/;
const VOICE = /^\[Voice note from Telegram, transcribed\.[^\]]*\]\s*/;

/** `undefined` when the text carries neither prefix, so it renders as typed. The model keeps the full text; only the display strips it. */
export function parseTelegramOrigin(raw: string): TelegramOrigin | undefined {
  let rest = raw;
  const topicMatch = TOPIC.exec(rest);
  if (topicMatch) rest = rest.slice(topicMatch[0].length);
  const voiceMatch = VOICE.exec(rest);
  if (voiceMatch) rest = rest.slice(voiceMatch[0].length);
  if (!topicMatch && !voiceMatch) return undefined;
  return { ...(topicMatch ? { topic: topicMatch[1]! } : {}), voice: Boolean(voiceMatch), text: rest };
}
