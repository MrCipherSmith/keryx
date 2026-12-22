// The look of the assistant's Telegram messages (the style guide): header icons, folded details, styled buttons,
// the copy button and the closed-request headers.

import { describe, expect, test } from "bun:test";
import { checkTelegramHtml } from "../remote/format-html";
import { finalText, headlineOf, renderEscalation } from "./escalation";
import { renderMirror } from "./mirror-render";
import { request } from "./telegram.test-helpers";

const entry = (kind: "you" | "assistant" | "note", text: string) => ({ kind, text, at: "2026-12-17T00:00:00.000Z" });

describe("mirrored chat lines", () => {
  test("headers carry one icon and a bold speaker; a note is an italic info line", () => {
    expect(renderMirror(entry("you", "hi <b>")).map((m) => m.text)).toEqual(["👤 <b>You</b> · in the app\nhi &lt;b&gt;"]);
    expect(renderMirror(entry("assistant", "**ok**")).map((m) => m.text)).toEqual(["<b>ok</b>"]);
    expect(renderMirror(entry("note", "paused <now>"))[0]).toEqual({ text: "ℹ️ <i>paused &lt;now&gt;</i>", parseMode: "HTML" });
  });

  test("a long reply that fits one message keeps its first paragraphs and folds the tail", () => {
    const text = `${"First paragraph, readable at once. ".repeat(14)}\n\n${"Second paragraph with more detail. ".repeat(20)}`;
    const [message, ...more] = renderMirror(entry("assistant", text));
    expect(more).toEqual([]);
    expect(message?.text.startsWith("First paragraph")).toBe(true);
    expect(message?.text).toContain("<blockquote expandable>Second paragraph");
    expect(message?.text.endsWith("</blockquote>")).toBe(true);
    expect(checkTelegramHtml(message?.text ?? "").ok).toBe(true);
  });

  test("a short reply is not folded, and a tail with code is never put inside a quote", () => {
    expect(renderMirror(entry("assistant", "short answer"))[0]?.text).not.toContain("blockquote");
    const text = `${"Intro text goes here. ".repeat(25)}\n\n${"Then explanation. ".repeat(20)}\n\n\`\`\`bash\nbun test\n\`\`\``;
    const out = renderMirror(entry("assistant", text));
    expect(out.map((m) => m.text).join("")).not.toContain("<blockquote");
    expect(out.map((m) => m.text).join("")).toContain("<pre>");
  });

  test("a reply too long for one message is split and cut with the note, not folded", () => {
    const out = renderMirror(entry("assistant", "line of text\n\n".repeat(3000)));
    expect(out.at(-1)?.text).toBe("… the rest is in the app.");
    expect(out.every((m) => !m.text.includes("blockquote"))).toBe(true);
  });
});

describe("the approval card", () => {
  const shell = (command: string, extra: Record<string, unknown> = {}) =>
    renderEscalation(request("r1", { tool: "shell_exec", args: command, project: "/work/app", sessionName: "refactor", ...extra }), {
      reason: "suggest-only",
      suggestion: { verdict: "allow", reason: "reads one file" },
    });

  test("a shell command card: icon header, bash block, folded reason, styled buttons and a copy button", () => {
    const card = shell("bun test src/a.test.ts");
    expect(card.text.startsWith("🔐 <b>Allow?</b> · <b>app</b> · refactor\n")).toBe(true);
    expect(card.text).toContain('<pre><code class="language-bash">bun test src/a.test.ts</code></pre>');
    expect(card.text).toContain("<blockquote expandable><b>Why you are asked</b>");
    expect(card.text).toMatch(/<b>Suggested answer<\/b>: allow\. reads one file<\/blockquote>/);
    expect(checkTelegramHtml(card.text).ok).toBe(true);
    expect(card.inlineKeyboard[0]).toEqual([
      { text: "✅ Allow", callback_data: "ast:allow:r1", style: "success" },
      { text: "❌ Deny", callback_data: "ast:deny:r1", style: "danger" },
    ]);
    expect(card.inlineKeyboard.at(-1)).toEqual([{ text: "📋 Copy", copyText: "bun test src/a.test.ts" }]);
  });

  test("the session's task opens the fold, before the reason, and is escaped", () => {
    const card = shell("bun test", { sessionTask: "Fix the <login> bug & add tests" });
    expect(card.text).toContain("<blockquote expandable><b>Working on</b>: Fix the &lt;login&gt; bug &amp; add tests\n<b>Why you are asked</b>");
    expect(card.text.match(/<blockquote/g)).toHaveLength(1);
    expect(card.text.indexOf("<pre>")).toBeLessThan(card.text.indexOf("Working on"));
    expect(checkTelegramHtml(card.text).ok).toBe(true);
  });

  test("no task, no Working on line", () => {
    const card = shell("bun test");
    expect(card.text).not.toContain("Working on");
    expect(card.text).toContain("<blockquote expandable><b>Why you are asked</b>");
  });

  test("the copy button exists at 256 characters and is gone at 257", () => {
    const copyOf = (card: ReturnType<typeof shell>) => card.inlineKeyboard.flat().find((button) => button.copyText !== undefined);
    expect(copyOf(shell(`echo ${"a".repeat(251)}`))?.copyText?.length).toBe(256);
    expect(copyOf(shell(`echo ${"a".repeat(252)}`))).toBeUndefined();
    // The limit counts code points, not UTF-16 units: 256 emoji (512 units) fit, 257 do not.
    const emoji = (count: number) => `echo ${"😀".repeat(count)}`.slice(0, 5) === "echo " ? `echo ${"😀".repeat(count)}` : "";
    const fits = copyOf(shell(emoji(251)));
    expect(fits).toBeDefined();
    expect(Array.from(fits?.copyText ?? "")).toHaveLength(256);
    expect(copyOf(shell(emoji(252)))).toBeUndefined();
    // Still allowed: a longer command that is fully shown keeps its Allow button.
    expect(shell(`echo ${"a".repeat(252)}`).verbs).toContain("allow");
  });

  test("no copy button for a command with hidden characters, and Allow stays dropped", () => {
    const card = shell("echo hi‮ there");
    expect(card.inlineKeyboard.flat().some((button) => button.copyText !== undefined)).toBe(false);
    expect(card.verbs).not.toContain("allow");
  });

  test("a non-shell tool is a plain block and has no copy button", () => {
    const card = renderEscalation(request("r1", { tool: "read_file", args: "src/a.ts" }), { reason: "suggest-only" });
    expect(card.text).toContain("<pre>src/a.ts</pre>");
    expect(card.text).not.toContain("language-bash");
    expect(card.inlineKeyboard.flat().some((button) => button.copyText !== undefined)).toBe(false);
  });

  test("a question card has the question header, not the permission one", () => {
    const row = request("r1", {
      kind: "ask",
      tool: "_keryx/ask_user",
      project: "/work/app",
      args: { question: "Which way?", options: [{ id: "a", label: "A", recommended: true }], allowFreeform: false },
    });
    const card = renderEscalation(row, { reason: "suggest-only" });
    expect(card.text.startsWith("❓ <b>Question</b> · <b>app</b>")).toBe(true);
    expect(card.text).not.toContain("🔐");
    expect(card.text).toContain("Asks you a question");
  });

  test("every callback_data stays within 64 bytes and the text within 4096", () => {
    const card = shell("x".repeat(1400));
    for (const button of card.inlineKeyboard.flat()) {
      if (button.callback_data !== undefined) expect(new TextEncoder().encode(button.callback_data).length).toBeLessThanOrEqual(64);
    }
    expect(card.text.length).toBeLessThanOrEqual(4096);
  });
});

describe("a closed request", () => {
  const head = headlineOf(request("r1", { tool: "shell_exec", args: "bun test", project: "/work/app" }));
  const record = { text: "unused", headline: head };

  test("the outcome swaps the icon and word and keeps the headline", () => {
    expect(finalText(record, "Answered", "allowed by you")).toBe("✅ <b>Allowed</b> · <b>app</b> · bun test");
    expect(finalText(record, "Answered", "denied by you")).toBe("❌ <b>Denied</b> · <b>app</b> · bun test");
    expect(finalText(record, "Answered", "dismissed by you")).toBe("❌ <b>Denied</b> · <b>app</b> · bun test");
    expect(finalText(record, "Expired", "no answer before the deadline")).toBe("⏰ <b>Expired</b> · <b>app</b> · bun test\n<i>no answer before the deadline</i>");
    expect(finalText(record, "Closed", "settled in the session")).toBe("↩️ <b>Answered in the app</b> · <b>app</b> · bun test\n<i>settled in the session</i>");
    expect(finalText(record, "Answered", "answered by you: <yes>")).toBe("✅ <b>Answered</b> · <b>app</b> · bun test\n<i>answered by you: &lt;yes&gt;</i>");
  });

  test("a card closed with no answer never claims one was given", () => {
    const gone = finalText(record, "Closed", "the session that asked is gone; nothing waits for this answer");
    expect(gone).toBe("⏹️ <b>Closed</b> · <b>app</b> · bun test\n<i>the session that asked is gone; nothing waits for this answer</i>");
    const failed = finalText(record, "Closed", "this request could not be recorded; answer it where the session asks");
    expect(failed.startsWith("⏹️ <b>Closed</b>")).toBe(true);
    const cancelled = finalText(record, "Closed", "cancelled");
    expect(cancelled.startsWith("⏹️ <b>Closed</b>")).toBe(true);
    for (const text of [gone, failed, cancelled]) expect(text).not.toContain("Answered in the app");
    // Only an answer given elsewhere reads as answered in the app.
    expect(finalText(record, "Answered", "answered in the assistant chat").startsWith("↩️ <b>Answered in the app</b>")).toBe(true);
    expect(finalText(record, "Closed", "settled in the session (answered there or cancelled)").startsWith("↩️ <b>Answered in the app</b>")).toBe(true);
  });

  test("without a headline the card's own header line takes the outcome", () => {
    const card = renderEscalation(request("r1", { tool: "shell_exec", args: "bun test" }), { reason: "suggest-only" });
    const closed = finalText({ text: card.text }, "Answered", "denied by you");
    expect(closed.startsWith("❌ <b>Denied</b> · <b>")).toBe(true);
    expect(closed).not.toContain("🔐");
  });
});
