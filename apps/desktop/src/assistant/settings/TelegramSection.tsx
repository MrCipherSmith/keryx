import { useEffect, useId, useState } from "react";
import { Button } from "../../components/Button";
import { Banner } from "../../components/Status";
import { Spinner } from "../../components/ui";
import { isStaleRefusal, type AssistantTelegramView, type TelegramChatExpected } from "../../platform/assistant";
import type { AssistantConfigValues, AssistantSettingsApi, AssistantSettingsStatus } from "./api";
import { fieldErrorText, SectionError, SettingsField } from "./SettingsField";

/** The classified failures `status` reports (R19), in words; the class itself is shown beside them. */
const FAILURE_TEXT: Readonly<Record<string, string>> = {
  "token-invalid": "Telegram refused the bot token.",
  "proxy-blocked": "A proxy blocked the connection to Telegram.",
  "tls-untrusted": "The connection to Telegram is not trusted: its certificate is not accepted on this machine.",
  "network-down": "Telegram could not be reached: the network is down.",
  "same-bot":
    "This bot is already used by the remote hub on this machine, so the assistant is off on Telegram. Each needs its own bot: create a second bot with BotFather and save its token here. Both bots may join the same group.",
  "config-invalid": "The assistant's settings file is invalid, so Telegram is not used.",
};

type Field = "chat" | "users" | "topic";
type Values = Record<Field, string>;
type Step = "token" | "chat" | "topic";

const EMPTY: Values = { chat: "", users: "", topic: "" };

function telegramState(telegram: AssistantTelegramView): { configured: boolean; failure?: { kind: string; host: string } } {
  if (telegram === "not-configured") return { configured: false };
  if (telegram === "configured") return { configured: true };
  return { configured: telegram.lastError?.kind !== "config-invalid", failure: telegram.lastError };
}

function valuesOf(config: AssistantConfigValues): Values {
  const { chatId, allowedUserIds, topicName } = config.telegram;
  return { chat: chatId === null ? "" : String(chatId), users: allowedUserIds.join(", "), topic: topicName ?? "" };
}

/** The text a field compares by: user ids as a normalized list, everything else trimmed. */
function normal(field: Field, text: string): string {
  return field === "users" ? text.split(",").map((word) => word.trim()).filter(Boolean).join(", ") : text.trim();
}

function chatIdOf(text: string): number | null {
  const value = Number(text.trim());
  return /^-?\d+$/.test(text.trim()) && Number.isSafeInteger(value) && value !== 0 ? value : null;
}

function userIdsOf(text: string): number[] | null {
  const words = text.split(",").map((word) => word.trim()).filter(Boolean);
  const ids = words.map(Number);
  return words.length > 0 && words.every((word) => /^\d+$/.test(word)) && ids.every((id) => Number.isSafeInteger(id) && id > 0) ? ids : null;
}

/** What a chat or users write expects to find stored: the values this section last read ("" fields are not set). */
function expectedChatOf(values: Values): TelegramChatExpected {
  return { chatId: chatIdOf(values.chat), userIds: userIdsOf(values.users) ?? [] };
}

/** How one write step ended: saved, refused (the field says why), or refused as stale (changed elsewhere). */
type Outcome = "saved" | "refused" | "stale";

const CHANGED_ELSEWHERE = "The Telegram settings changed elsewhere (another window or the CLI) since this tab loaded.";

/**
 * The assistant's own Telegram bot, not the `keryx serve` bot of Integrations. The token is never shown: only
 * whether one is set (`status` `tokenSet`). The chat, the users and the topic show the values this section last read
 * from `config show`. A save writes only what the operator changed from that read, and each write carries the values
 * it read: keryx compares them with the stored ones inside its write lock (review r1 F-011). When one moved, keryx
 * refuses it as stale and writes nothing: the operator's edits stay, with the newly saved values beside them, and the
 * untouched fields reload (review r2 F-049). The first refusal stops the save; after any write or conflict the settings
 * are read back.
 */
export function TelegramSection({ api, status, statusError = "", config, loaded, readConfig, readStatus }: {
  api: AssistantSettingsApi;
  status: AssistantSettingsStatus | null;
  /**
   * Why the last status read failed, or "": a failed read ends the checking spinner (review r1 F-038). The failure and
   * its Retry are the Process section's one banner; this section only says the state is unknown (review 2026-12-16 UX-102).
   */
  statusError?: string;
  /** The saved settings; null while loading, or when config.json cannot be used. */
  config: AssistantConfigValues | null;
  loaded: boolean;
  readConfig: () => Promise<AssistantConfigValues | null>;
  readStatus: () => Promise<void>;
}) {
  const heading = useId();
  const [token, setToken] = useState("");
  const [draft, setDraft] = useState<Values>(EMPTY);
  // What keryx held when this tab last read it (on load, after a save, after a conflict): a write that finds
  // something else stored refuses instead of overwriting another editor's change (review r1 F-011).
  const [baseline, setBaseline] = useState<Values>(EMPTY);
  // The values read before the last changed-elsewhere refusal: a field whose saved value moved since says so (review r2 F-049).
  const [before, setBefore] = useState<Values | null>(null);
  const [initialized, setInitialized] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<"token" | Field, string>>>({});
  // A condition of the whole section (changed elsewhere, could not be re-read), said under its Save button (review r2 F-049).
  const [sectionError, setSectionError] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (config && !initialized) {
      setDraft(valuesOf(config));
      setBaseline(valuesOf(config));
      setInitialized(true);
    }
  }, [config, initialized]);

  const state = status ? telegramState(status.telegram) : null;
  // A keryx older than flow 541 has no `tokenSet`; a configured bot has a token, the rest cannot be told.
  const tokenSet = status ? status.tokenSet ?? state?.configured === true : null;
  // What this section last read, not the settings another section's save re-read since: compared with those, a value
  // changed elsewhere would turn an untouched field into a write (review F-175).
  const saved = config ? baseline : EMPTY;
  // No verb clears a saved value, so a blank field is not a change: it keeps what is saved, and the screen says so
  // (review r1 F-010) instead of showing the field as Default or Not set.
  const changed = (field: Field) => normal(field, draft[field]) !== "" && normal(field, draft[field]) !== normal(field, saved[field]);
  const dirty = token.trim() !== "" || changed("chat") || changed("users") || changed("topic");
  const keeps = (field: Field) => config !== null && normal(field, draft[field]) === "" && normal(field, saved[field]) !== "";
  const edit = (field: Field, value: string) => setDraft((current) => ({ ...current, [field]: value }));

  const saveToken = async (): Promise<Outcome> => {
    try {
      await api.setToken(token.trim());
    } catch (error) {
      setErrors({ token: fieldErrorText("Bot token", ["token"], error) });
      return "refused";
    }
    setToken("");
    return "saved";
  };

  const saveChatAndUsers = async (): Promise<Outcome> => {
    const chatChanged = changed("chat");
    const chatId = chatChanged ? chatIdOf(draft.chat) : null;
    if (chatChanged && chatId === null) {
      setErrors({ chat: "Chat id must be a non-zero whole number, such as -1001234567890." });
      return "refused";
    }
    // A blank users field keeps the saved list (the chat id verb takes both).
    const users = userIdsOf(normal("users", draft.users) === "" ? baseline.users : draft.users);
    if (users === null) {
      setErrors({ users: "Allowed user ids must be positive whole numbers separated by commas." + (chatChanged ? " They are saved together with the chat id." : "") });
      return "refused";
    }
    // The chat id verb writes the users too, so it expects both as read; the users verb expects the list as read.
    const expected = expectedChatOf(baseline);
    try {
      if (chatId !== null) await api.setChat(chatId, users, expected);
      else await api.setUsers(users, expected.userIds);
    } catch (error) {
      if (isStaleRefusal(error)) return "stale";
      setErrors(chatId !== null ? { chat: fieldErrorText("Chat id", ["chat"], error) } : { users: fieldErrorText("Allowed user ids", ["user"], error) });
      return "refused";
    }
    return "saved";
  };

  const saveTopic = async (): Promise<Outcome> => {
    try {
      await api.setTopic(draft.topic.trim(), baseline.topic);
    } catch (error) {
      if (isStaleRefusal(error)) return "stale";
      setErrors({ topic: fieldErrorText("Topic name", ["topic"], error) });
      return "refused";
    }
    return "saved";
  };

  const save = async () => {
    setSaving(true);
    setErrors({});
    setSectionError("");
    const touched = { chat: changed("chat"), users: changed("users"), topic: changed("topic") };
    const steps: Array<[Step, () => Promise<Outcome>]> = [];
    if (token.trim() !== "") steps.push(["token", saveToken]);
    if (touched.chat || touched.users) steps.push(["chat", saveChatAndUsers]);
    if (touched.topic) steps.push(["topic", saveTopic]);
    const read = baseline;
    const done: Step[] = [];
    let stale = false;
    try {
      for (const [step, run] of steps) {
        const outcome = await run();
        stale = outcome === "stale";
        if (outcome !== "saved") break;
        done.push(step);
      }
      if (done.length === 0 && !stale) return;
      // Whether Telegram is configured, the token state and the saved values all come from keryx.
      const [fresh] = await Promise.all([readConfig(), done.length > 0 ? readStatus() : Promise.resolve()]);
      if (!fresh) {
        if (stale) setSectionError(`${CHANGED_ELSEWHERE} The saved values could not be re-read; your edits are kept: retry the save. Nothing was overwritten.`);
        return;
      }
      const stored = valuesOf(fresh);
      const refresh = (field: Field, step: Step) => done.includes(step) || !touched[field];
      // A saved field and any field the operator did not edit show what keryx holds now; a refused edit stays. After a
      // stale refusal (review r2 F-049) the edits stay beside the newly saved values, so a second Save replaces them on
      // purpose.
      setDraft((current) => ({
        ...current,
        ...(refresh("chat", "chat") ? { chat: stored.chat } : {}),
        ...(refresh("users", "chat") ? { users: stored.users } : {}),
        ...(refresh("topic", "topic") ? { topic: stored.topic } : {}),
      }));
      setBefore(stale ? read : null);
      setBaseline(stored);
      if (stale) {
        setSectionError(`${CHANGED_ELSEWHERE} The saved values are reloaded and shown beside your edits, which are kept: check them and save again. Nothing was overwritten.`);
      }
    } finally {
      setSaving(false);
    }
  };

  const hint = (field: Field, help: string) => {
    if (config && changed(field)) {
      const elsewhere = before !== null && normal(field, before[field]) !== normal(field, saved[field]);
      return `${elsewhere ? "Saved elsewhere" : "Saved"}: ${saved[field] || "not set"}`;
    }
    return keeps(field) ? `Saved: ${saved[field]}. A blank field keeps it: it cannot be cleared here.` : help;
  };
  const placeholder = (field: Field, empty: string) => (keeps(field) ? saved[field] : empty);

  return (
    <section className="settings-group" aria-labelledby={heading}>
      <h2 id={heading}>Telegram: the assistant's own bot</h2>
      <p className="settings-row-help">
        The bot the assistant asks you through. It is not the bot of Integrations → Telegram, which the <code>keryx serve</code> service uses.
      </p>
      {!status && statusError ? (
        <div className="settings-row">
          <div className="settings-row-text">
            <div className="settings-row-title">Status unavailable</div>
            <div className="settings-row-help">The assistant status could not be read; retry it under Process.</div>
          </div>
        </div>
      ) : !status ? (
        <div className="loading-row" role="status" aria-busy="true"><Spinner /> Checking the Telegram status…</div>
      ) : (
        <div className="settings-row">
          <div className="settings-row-text">
            <div className="settings-row-title">{state?.configured ? "Configured" : "Not configured"}</div>
            <div className="settings-row-help">Bot token: {tokenSet ? "set" : "not set"}</div>
          </div>
        </div>
      )}
      {state?.failure ? (
        <Banner tone="danger" role="status">
          {FAILURE_TEXT[state.failure.kind] ?? "The last delivery to Telegram failed."} ({state.failure.kind}, {state.failure.host})
        </Banner>
      ) : null}
      <SettingsField label="Bot token" error={errors.token} hint="From BotFather. It is sent to keryx on standard input and never shown again.">
        {(control) => (
          <input {...control} type="password" autoComplete="off" spellCheck={false} placeholder={tokenSet ? "Enter a new token to replace the saved one" : ""}
            value={token} disabled={saving} onChange={(event) => setToken(event.currentTarget.value)} />
        )}
      </SettingsField>
      {!loaded ? (
        <div className="loading-row" role="status" aria-busy="true"><Spinner /> Reading the Telegram settings…</div>
      ) : (
        <>
          <SettingsField label="Chat id" error={errors.chat} hint={hint("chat", "The forum supergroup's id. Saved together with the allowed user ids.")}>
            {(control) => (
              <input {...control} className="mono" inputMode="numeric" placeholder={placeholder("chat", "Not set")} value={draft.chat} disabled={saving}
                onChange={(event) => edit("chat", event.currentTarget.value)} />
            )}
          </SettingsField>
          <SettingsField label="Allowed user ids" error={errors.users} hint={hint("users", "Comma-separated Telegram user ids whose button presses count. Nobody else can answer.")}>
            {(control) => (
              <input {...control} className="mono" placeholder={placeholder("users", "Not set")} value={draft.users} disabled={saving} onChange={(event) => edit("users", event.currentTarget.value)} />
            )}
          </SettingsField>
          <SettingsField label="Topic name" error={errors.topic} hint={hint("topic", "The forum topic the assistant writes in. Not set: the default, <hostname> assistant. A saved name cannot be cleared here.")}>
            {(control) => (
              <input {...control} maxLength={128} placeholder={placeholder("topic", "Default")} value={draft.topic} disabled={saving} onChange={(event) => edit("topic", event.currentTarget.value)} />
            )}
          </SettingsField>
        </>
      )}
      <div className="settings-actions">
        <SectionError message={sectionError} />
        <Button variant="primary" type="button" disabled={!dirty || saving} onClick={() => void save()}>
          {saving ? "Saving…" : "Save Telegram"}
        </Button>
      </div>
    </section>
  );
}
