// An `ask_user` question of a Desktop session as a question with buttons in the session's hub topic.
//
// The rules are those of an approval there (`topic-approval.ts`): what is shown is shown whole and as literal text, a
// question that may hold a secret never leaves, and what only the Desktop operator decides stays in Desktop. The topic
// then says that a question waits and why, never what it asks.
//
// A clear request for a credential stays in Desktop whole. A question that asks the owner to hand something over, or
// that only may ask for a secret, keeps its option buttons and loses the typed answer: that could be a secret typed
// into Telegram.

import { hasHiddenChars, plainSpaces } from "../assistant/escalation";
import type { AskUserRequest } from "../lib/ask-user-contract";
import { asCodeBlock } from "../remote/code-block";
import { MAX_APPROVAL_PROMPT_CHARS, MAX_BUTTON_TEXT_CHARS, MAX_KEYBOARD_ROWS, OWN_ANSWER_BUTTON_LABEL } from "../remote/protocol";
import { redactSensitiveLines } from "../security/service";
import { judgeCredential } from "./credential-question";

export interface TopicQuestionCard {
  readonly text: string;
  /** One button per option, in the question's order: the position of a press names the option. */
  readonly rows: string[][];
  /** The question takes an answer in the operator's own words. */
  readonly own: boolean;
}

/** `desktop`: the question is answered only there; the sentence says why. */
export type TopicQuestion = ({ readonly kind: "card" } & TopicQuestionCard) | { readonly kind: "desktop"; readonly why: string };

const desktop = (why: string): TopicQuestion => ({ kind: "desktop", why });

/** One line: a line break inside an option must not draw a line that looks like another option. */
const oneLine = (text: string): string => text.replace(/\s*[\r\n]+\s*/g, " ⏎ ").trim();

function buttonLabel(text: string): string {
  if (text.length <= MAX_BUTTON_TEXT_CHARS) return text;
  const chars = [...text];
  while (chars.join("").length > MAX_BUTTON_TEXT_CHARS - 1) chars.pop();
  return `${chars.join("")}…`;
}

export function topicQuestion(request: AskUserRequest): TopicQuestion {
  const { question, options } = request;
  if (request.irreversible === true || request.action !== undefined) return desktop("It decides something that cannot be undone.");
  if (options.length === 0 || options.length > MAX_KEYBOARD_ROWS) return desktop("It cannot be shown here.");
  const listed = options.map((option, index) => {
    const description = oneLine(option.description);
    return `${index + 1}. ${oneLine(option.label)}${option.recommended === true ? " (recommended)" : ""}${description === "" ? "" : ` - ${description}`}`;
  });
  const asked = [question.trim(), "", ...listed].join("\n");
  const verdict = judgeCredential(question, options.map((option) => `${option.label}\n${option.description}`).join("\n"));
  if (verdict === "credential") return desktop("It is about credentials.");
  const own = request.allowFreeform === true && verdict === "ordinary";
  if (hasHiddenChars(plainSpaces(asked))) return desktop("It holds hidden characters.");
  const text = [
    asCodeBlock(asked),
    ...(request.untrustedContent === true ? ["It follows text from outside (a page, a tool or a child agent). Check it with care."] : []),
    ...(own ? [`To answer in your own words, press "${OWN_ANSWER_BUTTON_LABEL}" and reply to the message that follows.`] : []),
  ].join("\n");
  if (text.length > MAX_APPROVAL_PROMPT_CHARS) return desktop("It is too long to show here.");
  const rows = options.map((option, index) => [buttonLabel(`${index + 1}. ${oneLine(option.label)}`)]);
  // Serve redacts what it posts. A text that would change there is not the text this side judged. The options are read as
  // they were written too: `oneLine` puts a mark where a line break stood between a label and its secret.
  const written = options.flatMap((option) => [option.label, option.description]);
  if ([text, ...rows.flat(), ...written].some((shown) => redactSensitiveLines(shown) !== shown)) return desktop("It may hold a secret.");
  return { kind: "card", text, rows, own };
}
