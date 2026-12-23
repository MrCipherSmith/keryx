import { Button } from "../components/Button";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { Dialog } from "../components/ui";
import { openExternal } from "../platform/commands";
import type { TelegramAttachment } from "./telegramSession";

interface Props {
  supported: boolean;
  attachment?: TelegramAttachment | null;
  onControl: (operation: "status" | "attach" | "detach", topicName?: string) => Promise<boolean>;
  onSettings: () => void;
  onClose: () => void;
}

const unavailableMessages: Record<string, string> = {
  "serve-unavailable": "Start the local service in Integrations and try again.",
  "connection-lost": "The local service connection was lost. Check the service and try again.",
  "pairing-required": "No Telegram bot is connected. Connect one in Settings → Integrations, then share this session.",
  "bot-not-running": "The Telegram bot is not running. Check it in Settings → Integrations.",
  "capability-unavailable": "Update Keryx and restart the local service to share this session.",
  "lease-lost": "Reopen this session before sharing it.",
  "topic-archived": "The topic was archived. Share the session again to create a new one.",
  "operation-failed": "Keryx could not open the topic. Check the bot's access and try again.",
};

/** What leaves this machine for the topic, said before and while a session is shared. */
const SHARED_NOTICE = "Replies, questions and approval requests go to the topic. A request shows the full command or change, and everyone in the group can read it. Only the paired account can answer.";

export function TelegramSessionDialog({ supported, attachment, onControl, onSettings, onClose }: Props) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const name = useRef<HTMLInputElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const state = attachment?.state;
  useEffect(() => {
    const button = closeButton.current;
    if (!button) return;
    // Attach and detach replace or disable focused controls. When the browser
    // returns focus to the page, move it to the stable action in this dialog.
    const { activeElement, body } = button.ownerDocument;
    if (activeElement === body || !activeElement?.isConnected) button.focus();
  }, [state, busy]);
  // The bot may have been connected, or the service started, since this session's status was read.
  const check = useRef(onControl);
  useEffect(() => {
    if (supported) void check.current("status").catch(() => {});
  }, [supported]);
  const run = async (operation: "status" | "attach" | "detach", topicName?: string) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      if (!await onControl(operation, topicName)) setError("This session is unavailable. Reopen it and try again.");
    } catch {
      setError("Could not check the Telegram session. Check the local service and try again.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };
  const attach = (event: FormEvent) => {
    event.preventDefault();
    void run("attach", name.current?.value.trim());
  };
  // Dismiss first so Open Integrations cannot leave a portaled overlay over Settings if a parent only navigates.
  const openIntegrations = () => {
    onClose();
    onSettings();
  };

  // Portal to document.body so the overlay sits above the session pane; overlay registration (useEscape layout
  // effect) hides the native Browser webview before paint so Close is not covered on the right edge.
  return createPortal(<Dialog title="Telegram session" icon="telegram" overlayClassName="telegram-session-overlay" onClose={onClose}
    footer={<Button ref={closeButton} type="button" onClick={onClose}>Close</Button>}>
    {!supported ? <>
      <p>The <code>keryx</code> command this app uses cannot share Desktop sessions. Update it, then reopen this session.</p>
      <Button type="button" onClick={openIntegrations}>Open Integrations</Button>
    </> : state === "active" || state === "reconnecting" || state === "attaching" ? <>
      <p role="status">{state === "active" ? "This session is shared in Telegram." : state === "reconnecting" ? "Reconnecting to the Telegram topic…" : "Creating a Telegram topic…"}</p>
      <p>{SHARED_NOTICE}</p>
      <div className="settings-actions">
        {attachment?.topicUrl ? <Button type="button" onClick={() => void openExternal(attachment.topicUrl!).catch(() => setError("Could not open the Telegram topic."))}>Open topic</Button> : null}
        <Button type="button" disabled={busy} onClick={() => void run("detach")}>Detach</Button>
      </div>
    </> : <>
      {state === "unavailable" || attachment?.reason ? <p role="status">{unavailableMessages[attachment?.reason ?? ""] ?? "Telegram is unavailable for this session."}</p> : null}
      {attachment?.reason === "pairing-required" ? <div className="settings-actions">
        <Button variant="primary" type="button" onClick={openIntegrations}>Open Integrations</Button>
      </div> : <form onSubmit={attach}>
        <label className="field"><span className="field-label">Topic name (optional)</span><input ref={name} type="text" maxLength={100} disabled={busy} /></label>
        <p>{SHARED_NOTICE}</p>
        <div className="settings-actions">
          <Button variant="primary" type="submit" disabled={busy}>Share in Telegram</Button>
          <Button type="button" onClick={openIntegrations}>Open Integrations</Button>
        </div>
      </form>}
    </>}
    {error ? <p className="field-error" role="alert">{error}</p> : null}
  </Dialog>, document.body);
}
