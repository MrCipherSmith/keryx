// The dev bridge's mirrors of the native host: Settings → Assistant's limits and fixed argv table (src-tauri/src/assistant.rs
// `MAX_RIGHTS`, `MAX_SETTINGS_OUTPUT`, `run_cli`, `settings_call`) and the chat's send check and pending requests
// (src-tauri/src/assistant_chat.rs). Apart from bridge.ts, which starts a server when imported, so they can be tested.

/** The largest rights document `rights set` takes, in UTF-8 bytes. */
export const MAX_RIGHTS_BYTES = 256 * 1024;

/**
 * The most of a settings verb's stdout or stderr kept, in UTF-8 bytes. Derived from `MAX_RIGHTS_BYTES` so every
 * document `rights set` takes can be read back: `rights show --json` prints it nested one level deeper and indented,
 * with the path and the floor classes, so its answer is larger than the document (review F-178).
 */
export const MAX_SETTINGS_OUTPUT_BYTES = 4 * MAX_RIGHTS_BYTES;

const utf8 = new TextEncoder();

/** The longest answer text, in UTF-8 bytes (src-tauri/src/assistant.rs `MAX_ANSWER`). */
export const MAX_ANSWER_BYTES = 4000;

/** The largest text one `send_to_project` carries, in UTF-8 bytes (src-tauri/src/assistant_chat.rs `MAX_SEND_TEXT_BYTES`). */
export const MAX_SEND_TEXT_BYTES = 256 * 1024;

/** The longest settings word (key, value, name) and bot token, in UTF-8 bytes (src-tauri/src/assistant.rs `MAX_WORD`, `MAX_TOKEN`). */
export const MAX_SETTINGS_WORD_BYTES = 4096;
export const MAX_SETTINGS_TOKEN_BYTES = 512;

/** Why `text` cannot be sent to a project's session, or null (the host's `check_send`: empty, then bytes). */
export function sendTextProblem(text: string): string | null {
  if (!text.trim()) return "invalid: the text is empty";
  if (utf8.encode(text).length > MAX_SEND_TEXT_BYTES) return `invalid: the text is larger than ${MAX_SEND_TEXT_BYTES / 1024} KiB`;
  return null;
}

/** Rust's `char::is_control`: every Unicode Cc code point (C0, DEL and C1), not only the ASCII ones. */
export function hasControlChar(value: string): boolean {
  return /\p{Cc}/u.test(value);
}

/** A settings argument the host's `word` accepts: non-empty, no leading `--`, at most 4096 bytes, no control character. */
export function settingsWord(what: string, value: unknown): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(`${what} is empty.`);
  if (value.startsWith("--")) throw new Error(`${what} cannot start with "--".`);
  if (utf8.encode(value).length > MAX_SETTINGS_WORD_BYTES || hasControlChar(value)) throw new Error(`${what} is too long or contains control characters.`);
  return value;
}

/** A bot token the host's `telegram set-token` accepts (at most 512 bytes, no control character). */
export function settingsToken(token: string): string {
  if (!token) throw new Error("The bot token is empty.");
  if (utf8.encode(token).length > MAX_SETTINGS_TOKEN_BYTES || hasControlChar(token)) throw new Error("The bot token is too long or contains control characters.");
  return token;
}

/**
 * `config set` writes one key. The chat's provider and model are one pair (a model belongs to its provider), so a lone
 * `chat.provider` or `chat.model` write is refused: it would leave a model the provider does not offer
 * (`config set-chat-model` writes both). The same sentence as keryx's `setAssistantConfigValue`
 * (src/assistant/config-write.ts) and the host's `settings_call` (src-tauri/src/assistant.rs).
 */
export function loneChatPairKeyProblem(key: string): string | null {
  return key === "chat.provider" || key === "chat.model"
    ? `${key} is not written on its own: the chat's provider and model are one choice; use \`keryx assistant config set-chat-model <provider> <model>\``
    : null;
}

type PendingLine = { line: string; method: string | null };

/**
 * The agent's unanswered requests by JSON-RPC id key, oldest first (src-tauri/src/assistant_chat.rs). The method is kept
 * when a line is inserted, so counting the approvals waiting parses nothing (review r2 F-033).
 */
export class PendingLines {
  private readonly lines = new Map<string, PendingLine>();
  private sends = 0;

  constructor(private readonly sendMethod: string) {}

  get size(): number {
    return this.lines.size;
  }

  /** The requests waiting that are not sends the bridge answers itself: the chat's approvals. */
  get approvals(): number {
    return this.lines.size - this.sends;
  }

  entries(): [string, string][] {
    return [...this.lines].map(([key, kept]) => [key, kept.line]);
  }

  oldestKey(): string | undefined {
    return this.lines.keys().next().value;
  }

  set(key: string, line: string, method: string | null): void {
    this.delete(key);
    this.lines.set(key, { line, method });
    if (method === this.sendMethod) this.sends++;
  }

  delete(key: string): void {
    const kept = this.lines.get(key);
    if (!kept) return;
    this.lines.delete(key);
    if (kept.method === this.sendMethod) this.sends--;
  }

  clear(): void {
    this.lines.clear();
    this.sends = 0;
  }
}

export function rightsTooLarge(rights: string): boolean {
  return utf8.encode(rights).length > MAX_RIGHTS_BYTES;
}

/**
 * What the bridge hands back of a settings verb's output. A stdout past the limit is refused, as the host does: cut,
 * it is half a JSON view, and parsing it would fail with a misleading message. stderr is only shown, so it is capped.
 */
export function settingsOutput(verb: string, stdout: string, stderr: string): { stdout: string; stderr: string } {
  if (utf8.encode(stdout).length > MAX_SETTINGS_OUTPUT_BYTES) {
    throw new Error(`\`keryx ${verb}\` printed more than ${MAX_SETTINGS_OUTPUT_BYTES / 1024} KiB, so its answer was cut and is not used.`);
  }
  const errBytes = utf8.encode(stderr);
  return { stdout, stderr: errBytes.length > MAX_SETTINGS_OUTPUT_BYTES ? new TextDecoder().decode(errBytes.slice(0, MAX_SETTINGS_OUTPUT_BYTES)) : stderr };
}

// ---- the same fixed argv table as src-tauri/src/assistant.rs (settings_call) -----------------------------------

/** One settings verb: its argv after `keryx`, what goes on stdin, and the secret its output must never carry. */
export interface SettingsCall {
  argv: string[];
  stdin?: string;
  secret?: string;
}

function settingsUsers(ids: unknown): string {
  if (!Array.isArray(ids) || ids.length === 0) throw new Error("List at least one Telegram user id.");
  if (ids.some((id) => !Number.isSafeInteger(id) || id <= 0)) throw new Error("Every Telegram user id must be a positive whole number.");
  return ids.join(",");
}

/** The user ids a write expects to find stored: "" (not set) or positive whole numbers joined by ",". */
function settingsExpectedUsers(ids: unknown): string {
  if (!Array.isArray(ids)) throw new Error("The expected Telegram user ids are missing.");
  return ids.length === 0 ? "" : settingsUsers(ids);
}

/** The argv (and stdin) of one Settings → Assistant action, after the host's own input checks; an invalid input throws. */
export function assistantSettingsCall(action: Record<string, unknown>): SettingsCall {
  switch (action.type) {
    case "start": return { argv: ["assistant", "start"] };
    case "stop": return { argv: ["assistant", "stop"] };
    case "configSet": {
      const key = settingsWord("The setting name", action.key);
      const lone = loneChatPairKeyProblem(key);
      if (lone) throw new Error(lone);
      const value = settingsWord("The value", action.value);
      // The value the tab read (review r1 F-011): keryx refuses a value changed since.
      const expected = action.expected === undefined || action.expected === null ? []
        : [`--expected=${settingsWord("The expected value", action.expected)}`];
      return { argv: ["assistant", "config", "set", key, value, ...expected] };
    }
    case "configSetChatModel": {
      // An empty name is "not chosen"; the `=` spelling keeps an empty expected name one argument the CLI reads as "".
      const name = (what: string, value: unknown) => (value === "" ? "" : settingsWord(what, value));
      return {
        argv: [
          "assistant", "config", "set-chat-model",
          name("The chat provider", action.provider), name("The chat model", action.model),
          `--expected-provider=${name("The expected chat provider", action.expectedProvider)}`,
          `--expected-model=${name("The expected chat model", action.expectedModel)}`,
        ],
      };
    }
    case "configShow": return { argv: ["assistant", "config", "show", "--json"] };
    case "telegramSetToken": {
      const token = typeof action.token === "string" ? action.token.trim() : "";
      settingsToken(token);
      return { argv: ["assistant", "telegram", "set-token"], stdin: token, secret: token };
    }
    // The Telegram writes carry what the tab read (review r1 F-011); null, [] and "" are "not set".
    case "telegramSetChat": {
      const chatOk = (id: unknown) => Number.isSafeInteger(id) && id !== 0;
      // A null (or, as serde reads it, a missing) expected chat id is "not set".
      const expectedChat = action.expectedChatId ?? null;
      if (!chatOk(action.chatId) || !(expectedChat === null || chatOk(expectedChat))) {
        throw new Error("The chat id must be a non-zero whole number.");
      }
      return {
        argv: [
          "assistant", "telegram", "set-chat", String(action.chatId), settingsUsers(action.userIds),
          `--expected-chat=${expectedChat === null ? "" : String(expectedChat)}`,
          `--expected-users=${settingsExpectedUsers(action.expectedUserIds)}`,
        ],
      };
    }
    case "telegramSetUsers":
      return { argv: ["assistant", "telegram", "set-users", settingsUsers(action.userIds), `--expected-users=${settingsExpectedUsers(action.expectedUserIds)}`] };
    case "telegramSetTopic": {
      const expected = action.expectedTopic === "" ? "" : settingsWord("The expected topic name", action.expectedTopic);
      return { argv: ["assistant", "telegram", "set-topic", settingsWord("The topic name", action.name), `--expected-topic=${expected}`] };
    }
    case "rightsShow": return { argv: ["assistant", "rights", "show", "--json"] };
    case "rightsSet": {
      const rights = typeof action.rights === "string" ? action.rights : "";
      if (!rights.trim()) throw new Error("The rights document is empty.");
      if (rightsTooLarge(rights)) throw new Error(`The rights document is larger than ${MAX_RIGHTS_BYTES / 1024} KiB.`);
      // The revision the tab read (review r1 F-011): keryx refuses a file at another revision and writes nothing.
      const expected = action.expectedRevision;
      if (expected !== undefined && expected !== null && !(typeof expected === "number" && Number.isSafeInteger(expected) && expected >= 0)) {
        throw new Error("The expected rights revision must be a whole number of 0 or more.");
      }
      const revisionFlag = typeof expected === "number" ? [`--expected-revision=${expected}`] : [];
      return { argv: ["assistant", "rights", "set", ...revisionFlag], stdin: rights };
    }
    case "answer": {
      // As the host's `request_id`: 1 to 40 of letters, digits, `_` and `-`, not starting with `-`, so never a flag.
      if (typeof action.requestId !== "string" || !/^[A-Za-z0-9_][A-Za-z0-9_-]{0,39}$/.test(action.requestId)) throw new Error("The request id is not valid.");
      const decision = action.decision;
      if (decision !== "allow" && decision !== "deny" && decision !== "answer") throw new Error("The decision must be allow, deny or answer.");
      const text = action.text ?? undefined;
      const argv = ["assistant", "answer", action.requestId, decision];
      if (decision !== "answer") {
        if (text !== undefined) throw new Error("Only an answer carries text.");
        return { argv };
      }
      if (typeof text !== "string") throw new Error("The answer text is missing.");
      if (!text.trim()) throw new Error("The answer text is empty.");
      if (utf8.encode(text).length > MAX_ANSWER_BYTES) throw new Error(`The answer is longer than ${MAX_ANSWER_BYTES} bytes.`);
      return { argv, stdin: text };
    }
    default:
      throw new Error(`Assistant action not allowed: ${String(action.type)}`);
  }
}
