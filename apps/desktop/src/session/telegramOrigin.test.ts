import { expect, test } from "bun:test";
import { attachmentTag } from "../../../../src/assistant/attachment-tag";
import { FORWARDED_TAG } from "../../../../src/assistant/forwarded-tag";
import { parseTelegramOrigin, telegramFileLabel } from "./telegramOrigin";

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

test("a forwarded message is told apart, alone and after the other prefixes", () => {
  expect(parseTelegramOrigin(`${FORWARDED_TAG} the server is down`)).toEqual({ voice: false, forwarded: true, text: "the server is down" });
  expect(parseTelegramOrigin(`[Telegram, project topic "x" — /p] ${VOICE} ${FORWARDED_TAG} text`)).toEqual({ topic: "x", voice: true, forwarded: true, text: "text" });
});

test("files are told apart from the caption, alone and before a forward", () => {
  const files = [{ kind: "photo" as const, path: "/w/a.jpg" }, { kind: "file" as const, path: "/w/b.pdf", name: "b.pdf" }];
  expect(parseTelegramOrigin(`${attachmentTag(files)} look`)).toEqual({ voice: false, files, text: "look" });
  expect(parseTelegramOrigin(`[Telegram, project topic "x" — /p] ${attachmentTag(files)} ${FORWARDED_TAG} look`)).toEqual({ topic: "x", voice: false, files, forwarded: true, text: "look" });
  expect(files.map(telegramFileLabel)).toEqual(["Photo", "File: b.pdf"]);
});
