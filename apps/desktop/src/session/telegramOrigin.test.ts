import { expect, test } from "bun:test";
import { parseTelegramOrigin } from "./telegramOrigin";

const VOICE = "[Voice note from Telegram, transcribed. A short spoken recap of your reply is sent back as a voice note automatically: answer in text as usual and do not say you cannot reply by voice.]";

test("a project-topic prefix yields the topic and the bare text", () => {
  expect(parseTelegramOrigin('[Telegram, project topic "keryx-demo" — /Users/x/.cache/keryx-demo] Пришли мне ответ'))
    .toEqual({ topic: "keryx-demo", voice: false, text: "Пришли мне ответ" });
});

test("the voice tag alone marks a voice note without a topic", () => {
  expect(parseTelegramOrigin(`${VOICE} hello there`)).toEqual({ voice: true, text: "hello there" });
});

test("topic and voice tags together", () => {
  expect(parseTelegramOrigin(`[Telegram, project topic "x" — /p] ${VOICE} text`)).toEqual({ topic: "x", voice: true, text: "text" });
});

test("plain and malformed text is left alone", () => {
  expect(parseTelegramOrigin("just a message")).toBeUndefined();
  expect(parseTelegramOrigin('see [Telegram, project topic "x" — /p] later')).toBeUndefined();
  expect(parseTelegramOrigin('[Telegram, project topic "x" /p] hi')).toBeUndefined();
  expect(parseTelegramOrigin("[Voice note from Telegram] hi")).toBeUndefined();
  expect(parseTelegramOrigin('[Telegram, project topic "x" — /p')).toBeUndefined();
});
