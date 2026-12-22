// The dev bridge's Settings → Assistant limits (review F-178): every rights document `rights set` takes can be read
// back by `rights show --json`, and an answer cut at the read limit is refused instead of reaching JSON.parse.
import { expect, test } from "bun:test";
import {
  MAX_RIGHTS_BYTES, MAX_SEND_TEXT_BYTES, MAX_SETTINGS_OUTPUT_BYTES, PendingLines, assistantSettingsCall, hasControlChar,
  loneChatPairKeyProblem, rightsTooLarge, sendTextProblem, settingsOutput, settingsToken, settingsWord,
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

// ---- review 2026-12-16 (architecture-w2 F-001, degradation-w1 DEG-W1-01, frontend-w1 F-001, logic-w6 F-001) -------
// The bridge's settings argv table is the native host's `settings_call` (src-tauri/src/assistant.rs): the cases below are
// the ones its tests `assistant_settings_actions_build_fixed_argv`, `assistant_settings_refuse_flags_and_bad_ids_before_running`
// and `assistant_settings_refuse_a_lone_chat_provider_or_model_write_as_keryx_does` assert.

const argv = (action: Record<string, unknown>) => assistantSettingsCall(action).argv;
const refusal = (action: Record<string, unknown>): string => {
  try {
    assistantSettingsCall(action);
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error(`not refused: ${JSON.stringify(action)}`);
};

test("the bridge builds the host's fixed argv for every settings verb", () => {
  expect(argv({ type: "start" })).toEqual(["assistant", "start"]);
  expect(argv({ type: "stop" })).toEqual(["assistant", "stop"]);
  expect(argv({ type: "configSet", key: "tiers.triage", value: "small" })).toEqual(["assistant", "config", "set", "tiers.triage", "small"]);
  expect(argv({ type: "configSet", key: "tiers.triage", value: "small", expected: "large" }))
    .toEqual(["assistant", "config", "set", "tiers.triage", "small", "--expected=large"]);
  expect(argv({ type: "telegramSetChat", chatId: -1001234, userIds: [11, 22], expectedChatId: null, expectedUserIds: [] }))
    .toEqual(["assistant", "telegram", "set-chat", "-1001234", "11,22", "--expected-chat=", "--expected-users="]);
  expect(argv({ type: "telegramSetUsers", userIds: [5], expectedUserIds: [4] })).toEqual(["assistant", "telegram", "set-users", "5", "--expected-users=4"]);
  expect(argv({ type: "telegramSetTopic", name: "Keryx desk", expectedTopic: "" }))
    .toEqual(["assistant", "telegram", "set-topic", "Keryx desk", "--expected-topic="]);
  expect(argv({ type: "rightsShow" })).toEqual(["assistant", "rights", "show", "--json"]);
  expect(argv({ type: "configShow" })).toEqual(["assistant", "config", "show", "--json"]);
  expect(assistantSettingsCall({ type: "configShow" }).stdin).toBeUndefined();
});

test("the bridge refuses what the host refuses before anything runs", () => {
  expect(refusal({ type: "configSet", key: "--dir", value: "x" })).toContain("--");
  expect(refusal({ type: "configSet", key: "deadlineSeconds", value: "" })).toContain("empty");
  expect(refusal({ type: "telegramSetTopic", name: "a\nb", expectedTopic: "" })).toContain("control");
  expect(refusal({ type: "telegramSetChat", chatId: 0, userIds: [1], expectedChatId: null, expectedUserIds: [] })).toContain("chat id");
  expect(refusal({ type: "telegramSetUsers", userIds: [], expectedUserIds: [] })).toContain("at least one");
  expect(refusal({ type: "telegramSetUsers", userIds: [3, -1], expectedUserIds: [] })).toContain("positive");
  expect(refusal({ type: "telegramSetToken", token: "  " })).toContain("empty");
  expect(refusal({ type: "rightsSet", rights: "" })).toContain("empty");
  expect(refusal({ type: "revoke" })).toContain("not allowed");
});

test("the bridge builds the host's answer argv with the text on stdin and refuses what the host refuses", () => {
  expect(assistantSettingsCall({ type: "answer", requestId: "req_1-a", decision: "allow" })).toEqual({ argv: ["assistant", "answer", "req_1-a", "allow"] });
  expect(argv({ type: "answer", requestId: "r2", decision: "deny" })).toEqual(["assistant", "answer", "r2", "deny"]);
  const call = assistantSettingsCall({ type: "answer", requestId: "r3", decision: "answer", text: "use --force\nline 2" });
  expect(call.argv).toEqual(["assistant", "answer", "r3", "answer"]);
  expect(call.stdin).toBe("use --force\nline 2");
  for (const requestId of ["", "--x", "a b", "a;b", "x".repeat(41)]) {
    expect(refusal({ type: "answer", requestId, decision: "allow" })).toContain("request id");
  }
  expect(refusal({ type: "answer", requestId: "r", decision: "approve" })).toContain("decision");
  expect(refusal({ type: "answer", requestId: "r", decision: "answer" })).toContain("missing");
  expect(refusal({ type: "answer", requestId: "r", decision: "answer", text: "  " })).toContain("empty");
  expect(refusal({ type: "answer", requestId: "r", decision: "answer", text: "x".repeat(4001) })).toContain("longer");
  expect(refusal({ type: "answer", requestId: "r", decision: "allow", text: "x" })).toContain("Only an answer");
  expect(refusal({ type: "answer", requestId: "r", decision: "deny", text: "" })).toContain("Only an answer");
  expect(assistantSettingsCall({ type: "answer", requestId: "r", decision: "answer", text: "x".repeat(4000) }).stdin).toHaveLength(4000);
});

test("configSet: a lone chat key is refused for any value, and no chat.* key takes an empty value or expected value", () => {
  for (const key of ["chat.provider", "chat.model"]) {
    const wording = loneChatPairKeyProblem(key);
    expect(refusal({ type: "configSet", key, value: "ollama" })).toBe(wording!);
    expect(refusal({ type: "configSet", key, value: "" })).toBe(wording!);
    expect(refusal({ type: "configSet", key, value: "ollama", expected: "anthropic" })).toBe(wording!);
    expect(refusal({ type: "configSet", key, value: "  " })).toBe(wording!);
  }
  // As the host's `word`: an empty value or expected value is refused for every key, chat.* included.
  expect(refusal({ type: "configSet", key: "chat.other", value: "" })).toBe("The value is empty.");
  expect(refusal({ type: "configSet", key: "chat.other", value: "x", expected: "" })).toBe("The expected value is empty.");
  expect(refusal({ type: "configSet", key: "tiers.triage", value: "x", expected: "" })).toBe("The expected value is empty.");
});
