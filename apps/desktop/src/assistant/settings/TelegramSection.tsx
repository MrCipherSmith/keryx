import { useEffect, useId, useState } from "react";
import { Button } from "../../components/Button";
import { Banner } from "../../components/Status";
import { Spinner } from "../../components/ui";
import type { AssistantTelegramView } from "../../platform/assistant";
import type { AssistantConfigValues, AssistantSettingsApi, AssistantSettingsStatus } from "./api";
import { fieldErrorText, SettingsField } from "./SettingsField";

/** The classified failures `status` reports (R19), in words; the class itself is shown beside them. */
const FAILURE_TEXT: Readonly<Record<string, string>> = {
  "token-invalid": "Telegram refused the bot token.",
  "proxy-blocked": "A proxy blocked the connection to Telegram.",
  "tls-untrusted": "The connection to Telegram is not trusted: its certificate is not accepted on this machine.",
  "network-down": "Telegram could not be reached: the network is down.",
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

/**
 * The assistant's own Telegram bot, not the `keryx serve` bot of Integrations. The token is never shown: only
 * whether one is set (`status` `tokenSet`). The chat, the users and the topic show their saved values from
 * `config show`. The first refusal stops the save; after any write the status and the settings are read back.
 */
export function TelegramSection({ api, status, config, loaded, readConfig, readStatus }: {
  api: AssistantSettingsApi;
  status: AssistantSettingsStatus | null;
  /** The saved settings; null while loading, or when config.json cannot be used. */
  config: AssistantConfigValues | null;
  loaded: boolean;
  readConfig: () => Promise<AssistantConfigValues | null>;
  readStatus: () => Promise<void>;
}) {
  const heading = useId();
  const [token, setToken] = useState("");
  const [draft, setDraft] = useState<Values>(EMPTY);
  const [initialized, setInitialized] = useState(false);
  const [errors, setErrors] = useState<Partial<Record<"token" | Field, string>>>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (config && !initialized) {
      setDraft(valuesOf(config));
      setInitialized(true);
    }
  }, [config, initialized]);

  const state = status ? telegramState(status.telegram) : null;
  // A keryx older than flow 541 has no `tokenSet`; a configured bot has a token, the rest cannot be told.
  const tokenSet = status ? status.tokenSet ?? state?.configured === true : null;
  const saved = config ? valuesOf(config) : EMPTY;
  // A field cannot be cleared with these verbs, so a blank field is not a change.
  const changed = (field: Field) => normal(field, draft[field]) !== "" && normal(field, draft[field]) !== normal(field, saved[field]);
  const dirty = token.trim() !== "" || changed("chat") || changed("users") || changed("topic");
  const edit = (field: Field, value: string) => setDraft((current) => ({ ...current, [field]: value }));

  const saveToken = async (): Promise<boolean> => {
    try {
      await api.setToken(token.trim());
    } catch (error) {
      setErrors({ token: fieldErrorText("Bot token", ["token"], error) });
      return false;
    }
    setToken("");
    return true;
  };

  const saveChatAndUsers = async (): Promise<boolean> => {
    const chatChanged = changed("chat");
    const chatId = chatChanged ? chatIdOf(draft.chat) : null;
    if (chatChanged && chatId === null) {
      setErrors({ chat: "Chat id must be a non-zero whole number, such as -1001234567890." });
      return false;
    }
    const users = userIdsOf(draft.users);
    if (users === null) {
      setErrors({ users: "Allowed user ids must be positive whole numbers separated by commas." + (chatChanged ? " They are saved together with the chat id." : "") });
      return false;
    }
    try {
      if (chatId !== null) await api.setChat(chatId, users);
      else await api.setUsers(users);
    } catch (error) {
      setErrors(chatId !== null ? { chat: fieldErrorText("Chat id", ["chat"], error) } : { users: fieldErrorText("Allowed user ids", ["user"], error) });
      return false;
    }
    return true;
  };

  const saveTopic = async (): Promise<boolean> => {
    try {
      await api.setTopic(draft.topic.trim());
    } catch (error) {
      setErrors({ topic: fieldErrorText("Topic name", ["topic"], error) });
      return false;
    }
    return true;
  };

  const save = async () => {
    setSaving(true);
    setErrors({});
    const steps: Array<[Step, () => Promise<boolean>]> = [];
    if (token.trim() !== "") steps.push(["token", saveToken]);
    if (changed("chat") || changed("users")) steps.push(["chat", saveChatAndUsers]);
    if (changed("topic")) steps.push(["topic", saveTopic]);
    const done: Step[] = [];
    try {
      for (const [step, run] of steps) {
        if (!(await run())) break;
        done.push(step);
      }
      if (done.length > 0) {
        // Whether Telegram is configured, the token state and the saved values all come from keryx.
        const [fresh] = await Promise.all([readConfig(), readStatus()]);
        if (fresh) {
          const stored = valuesOf(fresh);
          setDraft((current) => ({
            ...current,
            ...(done.includes("chat") ? { chat: stored.chat, users: stored.users } : {}),
            ...(done.includes("topic") ? { topic: stored.topic } : {}),
          }));
        }
      }
    } finally {
      setSaving(false);
    }
  };

  const hint = (field: Field, help: string) => (config && changed(field) ? `Saved: ${saved[field] || "not set"}` : help);

  return (
    <section className="settings-group" aria-labelledby={heading}>
      <h2 id={heading}>Telegram: the assistant's own bot</h2>
      <p className="settings-row-help">
        The bot the assistant asks you through. It is not the bot of Integrations → Telegram, which the <code>keryx serve</code> service uses.
      </p>
      {!status ? (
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
              <input {...control} className="mono" inputMode="numeric" placeholder="Not set" value={draft.chat} disabled={saving}
                onChange={(event) => edit("chat", event.currentTarget.value)} />
            )}
          </SettingsField>
          <SettingsField label="Allowed user ids" error={errors.users} hint={hint("users", "Comma-separated Telegram user ids whose button presses count. Nobody else can answer.")}>
            {(control) => (
              <input {...control} className="mono" placeholder="Not set" value={draft.users} disabled={saving} onChange={(event) => edit("users", event.currentTarget.value)} />
            )}
          </SettingsField>
          <SettingsField label="Topic name" error={errors.topic} hint={hint("topic", "The forum topic the assistant writes in. Blank: the default, <hostname> assistant.")}>
            {(control) => (
              <input {...control} maxLength={128} placeholder="Default" value={draft.topic} disabled={saving} onChange={(event) => edit("topic", event.currentTarget.value)} />
            )}
          </SettingsField>
        </>
      )}
      <div className="settings-actions">
        <Button variant="primary" type="button" disabled={!dirty || saving} onClick={() => void save()}>
          {saving ? "Saving…" : "Save Telegram"}
        </Button>
      </div>
    </section>
  );
}
