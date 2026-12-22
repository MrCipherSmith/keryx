import { useEffect, useState } from "react";
import { Button } from "../components/Button";
import { Badge } from "../components/Status";
import { assistantStatus, type AssistantStatusView } from "../platform/assistant";

function stateOf(status: AssistantStatusView): { label: string; tone: "ok" | "warn" | "neutral" } {
  const { telegram } = status;
  if (telegram === "not-configured") return { label: "not configured", tone: "neutral" };
  if (typeof telegram !== "string" && telegram.lastError) {
    if (telegram.lastError.kind === "same-bot") return { label: "off: the remote hub uses this bot", tone: "warn" };
    return { label: telegram.lastError.kind === "config-invalid" ? "configuration invalid" : "delivery failing", tone: "warn" };
  }
  return { label: "configured", tone: "ok" };
}

/**
 * Settings → Integrations → Telegram shows the `keryx serve` bot. The assistant has its own bot, set up under
 * Settings → Assistant: this card says so and shows that bot's state, so neither screen looks unconfigured
 * when the other one holds the settings.
 */
export function AssistantTelegramPointer({ onOpen, load = assistantStatus }: { onOpen: () => void; load?: () => Promise<AssistantStatusView> }) {
  const [status, setStatus] = useState<AssistantStatusView | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let current = true;
    load().then(
      (next) => {
        if (current) setStatus(next);
      },
      () => {
        if (current) setFailed(true);
      },
    );
    return () => {
      current = false;
    };
  }, [load]);

  const state = status ? stateOf(status) : null;
  return (
    <section className="settings-group" aria-labelledby="assistant-telegram-pointer">
      <h3 id="assistant-telegram-pointer">Assistant's Telegram bot</h3>
      <div className="settings-row">
        <div className="settings-row-text">
          <div className="settings-row-help">
            The assistant sends its requests through its own bot, set up in Settings → Assistant. The bot below belongs to keryx serve.
          </div>
          <div className="settings-row-help">
            {failed ? "The assistant's state could not be read." : status === null ? "Reading the assistant status" : `${status.running ? "The assistant is running" : "The assistant is stopped"}${status.chatId ? `, chat ${status.chatId}` : ""}.`}
          </div>
        </div>
        {state ? <Badge tone={state.tone}>{state.label}</Badge> : null}
        <Button size="sm" onClick={onOpen}>Open Assistant settings</Button>
      </div>
    </section>
  );
}
