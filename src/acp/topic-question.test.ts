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
test("a secret on the line under its label stays in Desktop, in the question and in an option", () => {
  // Made up, and put together here so that no scanner reads one in the file. The label is one `judgeCredential` lets through.
  const secret = ["kD8f2LmQp9", "xZr4TvWn7Yb3"].join("");
  expect(why({ question: `The notes say\n\nBearer:\n${secret}\n\nKeep this line?` })).toBe("It may hold a secret.");
  expect(why({ options: [{ id: "a", label: "Left", description: `Bearer:\n${secret}` }, { id: "b", label: "Right", description: "" }] })).toBe("It may hold a secret.");
});

test("ordinary text under such a word keeps the question's buttons", () => {
  const shown = ask({ question: "Which way?\n\nTokens:\n- colour tokens stay\n- spacing tokens move", options: options("Left", "Right") });
  expect(shown).toMatchObject({ kind: "card", rows: [["1. Left"], ["2. Right"]] });
});

/** Hand something over, or only may be a secret: option buttons stay, a typed answer never. */
const NO_TYPED = [
  "What is your OpenAI key?", "Paste STRIPE_KEY", "Enter the value of FOO", "What is the code?", "Дай ключ OpenAI", "Пришлите код",
  "Paste the service account JSON key", "Enter the map key", "What should DB_PASS be?", "What is DB_PW?", "Which PAT should I use?", "Paste the .env file", "Paste the contents of id_rsa",
  "Paste your .npmrc contents", "Paste the Authorization header", "What are the login details for staging?", "Which code did you receive?", "Пришли креды", "Какой пасс?", "Скинь содержимое .env", "Какой код пришёл?",
  "Reply with the code", "Write the SMS digits here", "Upload the certificate", "Can you copy the service account file here?", "What is the service account JSON?", "What are the six digits?", "MYSQL_URL?", "Подскажи код", "Какой код?", "What is your password hash?", "What is the error code from the authenticator?", "Which code?", "Покажи ключ",
  "Send the report to which team?", "Share the build output", "Напиши название ветки",
];
/** Shown with options; typed text is offered too where the question takes it. */
const ORDINARY = [
  "How many tokens may a turn use?", "Which token limit?", "Raise MAX_TOKEN_LIMIT?", "Which key binding?", "Which key binding opens the list?", "Which primary key?", "What is the key difference?",
  "Which code path first?", "Which code style?", "Should I pin the dependency?", "Which value is the default?", "Is the keyboard layout right?", "Какой ключевой экран первым?", "Какой лимит токенов?", "Какой стиль кода?",
];
/** Shown with options, with or without a typed answer. */
const SHOWN = [
  "Which key should sort the table?", "What are the key requirements?", "What is the exit code?", "What is the commit hash?", "По какому ключу сортировать?", "Which password hashing library?", "Which secret scanner should CI use?",
  "Which key binding?", "Which token limit?", "Which code style?",
];

test("a question about a credential stays in Desktop, in English and in Russian, also when only options answer it", () => {
  for (const question of CREDENTIALS) for (const allowFreeform of [true, false]) expect([question, why({ question, allowFreeform })]).toEqual([question, "It is about credentials."]);
  expect(why({ options: options("Use the .env secret", "Right") })).toBe("It is about credentials.");
});

test("a question that asks to hand something over, or only may ask for a secret, keeps its buttons and loses the typed answer", () => {
  for (const question of NO_TYPED) {
    const shown = ask({ question, allowFreeform: true });
    if (shown.kind === "card") {
      expect([question, shown.own, shown.rows.length]).toEqual([question, false, 2]);
      expect([question, shown.text.includes(OWN_ANSWER_BUTTON_LABEL)]).toEqual([question, false]);
    } else expect(shown.why).toBe("It is about credentials.");
  }
  // Doubtful, not clear: the buttons are shown.
  for (const question of ["What is your OpenAI key?", "Enter the map key", "Which PAT should I use?", "What should DB_PASS be?", "Send the report to which team?"]) expect([question, ask({ question }).kind]).toEqual([question, "card"]);
  // A verb in an option is not a request.
  const send = ask({ question: "Ship it?", options: options("Send now", "Later"), allowFreeform: true });
  expect(send.kind === "card" && send.own).toBe(true);
});

test("ordinary questions about keys, tokens and code are shown, with the typed answer when the question takes it", () => {
  for (const question of ORDINARY) {
    const shown = ask({ question, allowFreeform: true });
    expect([question, shown.kind === "card" && shown.own]).toEqual([question, true]);
  }
  for (const question of SHOWN) for (const allowFreeform of [true, false]) expect([question, ask({ question, allowFreeform }).kind]).toEqual([question, "card"]);
  // An ordinary phrase beside a credential hides nothing.
  expect(why({ question: "Key bindings done. Which key name holds the password?" })).toBe("It is about credentials.");
  // After a verb that hands something over, an ordinary phrase does not apply.
  const sorted = ask({ question: "Paste the sort key", allowFreeform: true });
  expect(sorted.kind === "card" && sorted.own).toBe(false);
});
