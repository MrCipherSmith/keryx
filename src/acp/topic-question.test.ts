// Which `ask_user` questions the topic may show, and which stay in Desktop with a reason.

import { expect, test } from "bun:test";
import type { AskUserRequest } from "../lib/ask-user-contract";
import { MAX_BUTTON_TEXT_CHARS, OWN_ANSWER_BUTTON_LABEL } from "../remote/protocol";
import { topicQuestion } from "./topic-question";

const options = (...labels: string[]): AskUserRequest["options"] => labels.map((label, index) => ({ id: `o${index}`, label, description: "" }));
const ask = (over: Partial<AskUserRequest> = {}) => topicQuestion({ question: "Which way?", options: options("Left", "Right"), ...over });
const why = (over: Partial<AskUserRequest>): string => {
  const shown = ask(over);
  return shown.kind === "desktop" ? shown.why : "shown";
};

test("the question, every option and its description are shown whole; one button per option", () => {
  const shown = ask({ options: [{ id: "a", label: "Left", description: "shorter\n2. Right", recommended: true }, { id: "b", label: "Right", description: "" }] });
  if (shown.kind !== "card") throw new Error(shown.why);
  // A line break in an option cannot draw a line that looks like another option.
  expect(shown.text).toBe("```\nWhich way?\n\n1. Left (recommended) - shorter ⏎ 2. Right\n2. Right\n```");
  expect(shown.rows).toEqual([["1. Left"], ["2. Right"]]);
  expect(shown.own).toBe(false);
});

test("free text is offered only when the question takes it, and the text says how", () => {
  const shown = ask({ allowFreeform: true });
  if (shown.kind !== "card") throw new Error(shown.why);
  expect(shown.own).toBe(true);
  expect(shown.text).toContain(`press "${OWN_ANSWER_BUTTON_LABEL}" and reply`);
});

test("a question after outside text says so", () => {
  const shown = ask({ untrustedContent: true });
  expect(shown.kind === "card" && shown.text.includes("text from outside")).toBe(true);
});

test("a long label is cut on its button and whole in the text", () => {
  const label = `${"wide ".repeat(20)}end`;
  const shown = ask({ options: options(label, "Right") });
  if (shown.kind !== "card") throw new Error(shown.why);
  expect(shown.rows[0]![0]!.length).toBeLessThanOrEqual(MAX_BUTTON_TEXT_CHARS);
  expect(shown.rows[0]![0]!.endsWith("…")).toBe(true);
  expect(shown.text).toContain(label);
});

test("what only the Desktop operator decides, and what cannot be shown whole, stays in Desktop with the reason", () => {
  expect(why({ irreversible: true })).toBe("It decides something that cannot be undone.");
  expect(why({ action: "release" })).toBe("It decides something that cannot be undone.");
  expect(why({ question: `Which way? ${"x ".repeat(1_600)}` })).toBe("It is too long to show here.");
  expect(why({ question: "Which\u202e way?" })).toBe("It holds hidden characters.");
  expect(why({ question: "Which\u2800 way?" })).toBe("It holds hidden characters.");
  // A no-break space is typography in a question.
  expect(why({ question: "Which way\u00a0?" })).toBe("shown");
  expect(why({ options: options(..."abcdefghi") })).toBe("It cannot be shown here.");
  expect(why({ options: options(..."abcdefgh") })).toBe("shown");
  expect(why({ options: options(`sk-ant-api03-${"a1B2".repeat(12)}`, "Right") })).toBe("It may hold a secret.");
});

const CREDENTIALS = [
  "Paste the API key", "What is the DB password?", "Which access tokens do we rotate?", "Enter the one-time code", "Введите пароль от базы", "Пришли токен бота",
  "What should DB_PASSWORD be?", "Paste the value of OPENAI_API_KEY", "Paste your GITHUB_TOKEN", "AWS_SECRET_ACCESS_KEY", "What is dbPassword set to?", "Set apiKey?", "Set APIKey?",
  "Enter the verification code from the SMS", "What is the PIN?", "What passwd should I use?", "Paste the connection string for the database", "Введите код из СМС", "Какой ПИН-код?",
];
/** Not a named credential, but the answer could be one: closed only where it may be typed. */
const MAYBE = ["What is your OpenAI key?", "Paste STRIPE_KEY", "Paste the code you received", "Enter the value of FOO", "What is the code?", "Дай ключ OpenAI", "Пришлите код"];
const ORDINARY = [
  "How many tokens may a turn use?", "Which token limit?", "Raise MAX_TOKEN_LIMIT?", "Which key binding?", "Which key binding opens the list?", "Which primary key?", "What is the key difference?",
  "Which code path first?", "Which code style?", "Should I pin the dependency?", "Which value is the default?", "Is the keyboard layout right?", "Какой ключевой экран первым?", "Какой лимит токенов?", "Какой стиль кода?",
];

test("a question about a credential stays in Desktop, in English and in Russian, also when only options answer it", () => {
  for (const question of CREDENTIALS) for (const allowFreeform of [true, false]) expect([question, why({ question, allowFreeform })]).toEqual([question, "It is about credentials."]);
  expect(why({ options: options("Use the .env secret", "Right") })).toBe("It is about credentials.");
});

test("a question that asks for a key, a code or a bare value is never answered with typed text in the topic", () => {
  for (const question of MAYBE) {
    expect([question, why({ question, allowFreeform: true })]).toEqual([question, "It is about credentials."]);
    const shown = ask({ question });
    expect([question, shown.kind === "card" && shown.own]).toEqual([question, false]);
    expect([question, shown.kind]).toEqual([question, "card"]);
  }
});

test("ordinary questions about keys, tokens and code are shown", () => {
  for (const question of ORDINARY) expect([question, why({ question, allowFreeform: true })]).toEqual([question, "shown"]);
  // An ordinary phrase beside a credential hides nothing.
  expect(why({ question: "Key bindings done. Which key name holds the password?" })).toBe("It is about credentials.");
});
