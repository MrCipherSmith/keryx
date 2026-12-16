// The dev bridge's Settings → Assistant limits (review F-178): every rights document `rights set` takes can be read
// back by `rights show --json`, and an answer cut at the read limit is refused instead of reaching JSON.parse.
import { expect, test } from "bun:test";
import {
  MAX_RIGHTS_BYTES, MAX_SEND_TEXT_BYTES, MAX_SETTINGS_OUTPUT_BYTES, PendingLines, hasControlChar, loneChatPairKeyProblem,
  rightsTooLarge, sendTextProblem, settingsOutput, settingsToken, settingsWord,
} from "../../dev/assistantSettingsLimits";

/** The largest pretty-printed rights document (as rightsDocument writes it) of project overrides within `maxBytes`. */
function rightsDocumentWithin(maxBytes: number): string {
  const projects: Record<string, Record<string, string>> = {};
  let fits = "";
  for (let i = 0; ; i += 1) {
    projects[`/work/project-${i}`] = { "project-write": "never", "read-only-tool": "suggest-only" };
    if (i % 20 !== 19) continue;
    const text = JSON.stringify({ version: 1, default: "suggest-only", classes: {}, projects }, null, 2);
    if (text.length > maxBytes) return fits;
    fits = text;
  }
}

test("F-178: the largest rights document the bridge writes is read back whole by rights show", () => {
  const document = rightsDocumentWithin(MAX_RIGHTS_BYTES);
  expect(document.length).toBeGreaterThan(MAX_RIGHTS_BYTES - 4096);
  expect(rightsTooLarge(document)).toBe(false);
  // `rights show --json` nests the document one level deeper and adds the path, the revision and the floor classes.
  const shown = JSON.stringify({
    schemaVersion: 1, outcome: "ok", path: "/data/assistant/rights.json", source: "file", revision: 9, rightsVersion: 7,
    floorClasses: ["publish", "destructive"], rights: JSON.parse(document) as unknown,
  }, null, 2);
  expect(new TextEncoder().encode(shown).length).toBeGreaterThan(MAX_RIGHTS_BYTES);
  const kept = settingsOutput("assistant rights show", shown, "");
  expect(kept.stdout).toBe(shown);
  expect(() => JSON.parse(kept.stdout) as unknown).not.toThrow();
});

test("F-178: the write limit counts bytes and the read limit is at least the write limit", () => {
  expect(MAX_SETTINGS_OUTPUT_BYTES >= MAX_RIGHTS_BYTES).toBe(true);
  expect(rightsTooLarge("a".repeat(MAX_RIGHTS_BYTES))).toBe(false);
  expect(rightsTooLarge("a".repeat(MAX_RIGHTS_BYTES + 1))).toBe(true);
  // Two bytes per character in UTF-8: half the characters already reach the limit.
  expect(rightsTooLarge("é".repeat(MAX_RIGHTS_BYTES / 2 + 1))).toBe(true);
});

test("F-178: an answer longer than the read limit is refused as cut, and stderr is capped", () => {
  expect(() => settingsOutput("assistant rights show", "a".repeat(MAX_SETTINGS_OUTPUT_BYTES + 1), "")).toThrow(/more than .* KiB/);
  const kept = settingsOutput("assistant config set", "saved", "e".repeat(MAX_SETTINGS_OUTPUT_BYTES + 10));
  expect(kept.stdout).toBe("saved");
  expect(kept.stderr.length).toBe(MAX_SETTINGS_OUTPUT_BYTES);
});

// ---- flow 542 T15: the bridge's mirrors of the host's limits and the attention count ----------------------------

test("r1 F-050/F-058: a text over 256 KiB is refused by bytes, not by UTF-16 length", () => {
  expect(sendTextProblem("a".repeat(MAX_SEND_TEXT_BYTES))).toBeNull();
  expect(sendTextProblem("a".repeat(MAX_SEND_TEXT_BYTES + 1))).toMatch(/^invalid: the text is larger than 256 KiB/);
  // Half as many characters, twice the bytes: the host's `text.len()` counts these over the limit.
  expect(sendTextProblem("é".repeat(MAX_SEND_TEXT_BYTES / 2 + 1))).toMatch(/^invalid:/);
  expect(sendTextProblem("  ")).toBe("invalid: the text is empty");
});

test("r1 F-050: a settings word counts bytes and refuses every control character the host refuses", () => {
  expect(hasControlChar("a\u0085b")).toBe(true); // C1: Rust is_control, outside [\u0000-\u001f\u007f]
  expect(hasControlChar("plain é")).toBe(false);
  expect(() => settingsWord("The value", "a\u0085b")).toThrow(/control characters/);
  expect(() => settingsWord("The value", "é".repeat(2049))).toThrow(/too long/);
  expect(settingsWord("The value", "é".repeat(2048))).toBe("é".repeat(2048));
  expect(() => settingsToken("t".repeat(513))).toThrow(/too long/);
  expect(() => settingsToken("é".repeat(257))).toThrow(/too long/);
  expect(() => settingsToken("tok\u009fen")).toThrow(/control characters/);
  expect(settingsToken("123:abc")).toBe("123:abc");
});

test("r2 F-014/F-032: a lone chat.provider or chat.model write is refused in keryx's words, any other key is not", () => {
  // The sentence of keryx's `setAssistantConfigValue` (src/assistant/config-write.ts) and of the native host.
  for (const key of ["chat.provider", "chat.model"]) {
    expect(loneChatPairKeyProblem(key)).toBe(
      `${key} is not written on its own: the chat's provider and model are one choice; use \`keryx assistant config set-chat-model <provider> <model>\``,
    );
  }
  expect(loneChatPairKeyProblem("telegram.enabled")).toBeNull();
  expect(loneChatPairKeyProblem("chat.providers")).toBeNull();
});

test("r2 F-033: the approvals waiting are counted from the stored method, with no JSON.parse", () => {
  const send = "_keryx/assistant/send_to_project";
  const pending = new PendingLines(send);
  pending.set("1", '{"id":1,"method":"session/request_permission"}', "session/request_permission");
  pending.set("2", `{"id":2,"method":"${send}"}`, send);
  pending.set("3", "not json", null);
  const parse = JSON.parse;
  let parses = 0;
  JSON.parse = ((...args: Parameters<typeof JSON.parse>) => {
    parses++;
    return parse(...args);
  }) as typeof JSON.parse;
  try {
    expect(pending.approvals).toBe(2);
  } finally {
    JSON.parse = parse;
  }
  expect(parses).toBe(0);
  pending.delete("1");
  pending.set("2", `{"id":2,"method":"${send}"}`, send); // a replaced line is counted once
  expect(pending.approvals).toBe(1);
  expect(pending.size).toBe(2);
  expect(pending.oldestKey()).toBe("3");
  pending.delete("2");
  expect(pending.approvals).toBe(1);
  pending.clear();
  expect([pending.size, pending.approvals]).toEqual([0, 0]);
});
