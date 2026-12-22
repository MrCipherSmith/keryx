import { Button } from "../components/Button";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import QRCode from "qrcode";
import { Dialog } from "../components/ui";
import { openExternal } from "../platform/commands";
import { telegramChannelAction, telegramChannelStatus, telegramConnection, type TelegramChannelOperation, type TelegramChannelStatus, type TelegramChannelRequest } from "../platform/telegramChannel";
import { TelegramBotCard } from "./TelegramBotCard";

const POLL_MS = 3000;

const membershipStatus: Readonly<Record<string, string>> = {
  none: "Keryx has not received a bot membership update during this pairing.",
  "before-claim": "Telegram sent a membership update before the account claimed the pairing code.",
  deferred: "A membership update is queued for account confirmation.",
  "different-account": "The latest membership update came from a different Telegram account.",
  "unsupported-chat": "The latest membership update was for a chat that is not a group.",
  "unsupported-role": "The latest membership update did not add or promote the bot.",
  inspecting: "Keryx received a matching membership update and checked the group.",
};

function pairingLink(username: string | undefined, code: string | undefined): string | null {
  if (!username || !/^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(username) || !code || !/^[A-Z2-9]{8}$/.test(code)) return null;
  return `https://t.me/${username}?start=${code}`;
}

function failureMessage(code: string): string {
  switch (code) {
    case "rejected": case "invalid": case "invalid-staging": return "Telegram could not accept the bot token. Check it in BotFather and try again.";
    case "conflict": return "The channel changed or another operation is active. Refresh the status and try again.";
    case "no-answer": return "The result is uncertain. Refresh the channel status before retrying.";
    case "unreachable": case "serve-down": return "The local service or Telegram could not be reached. Check the service and try again.";
    default: return "The channel action could not be completed. Refresh the status and try again.";
  }
}

/** Why no test message arrived. An older service sends one code, `unavailable`, for every reason. */
function testFailureMessage(code: string): string {
  switch (code) {
    case "not-running": return "Not sent. The bot is not running.";
    case "unreachable": return "Not sent. Telegram does not answer.";
    case "token-rejected": return "Not sent. Telegram no longer accepts this bot token.";
    case "bot-removed": return "Not sent. The bot is not in the group.";
    case "rate-limited": return "Not sent. Telegram asks to wait. Try again in a minute.";
    case "send-failed": case "unavailable": return "Not sent. Telegram did not accept the message.";
    case "conflict": return "Not sent. The connection changed. Try again.";
    case "serve-down": return "Not sent. The local service is not running.";
    default: return "The result is unknown. Look in the group before you try again.";
  }
}

/** The service builds the link; only a link to a private group's General topic is opened. */
const GROUP_LINK = /^https:\/\/t\.me\/c\/[1-9][0-9]*\/1$/;

function withoutSpentCode(operation: TelegramChannelOperation): TelegramChannelOperation {
  const pairing = operation.pairing;
  if (!pairing || (pairing.state === "waiting-for-user" && pairing.expiresAt > Date.now())) return operation;
  const { code: _code, ...rest } = pairing;
  return { ...operation, pairing: rest };
}

function PairingQr({ link }: { link: string }) {
  const qr = useMemo(() => QRCode.create(link, { errorCorrectionLevel: "M" }).modules, [link]);
  const margin = 4;
  const cells: ReactNode[] = [];
  for (let row = 0; row < qr.size; row += 1) {
    for (let col = 0; col < qr.size; col += 1) {
      if (qr.get(row, col)) cells.push(<rect key={`${row}-${col}`} x={col + margin} y={row + margin} width="1" height="1" />);
    }
  }
  return <svg role="img" aria-label="Pairing QR code" viewBox={`0 0 ${qr.size + margin * 2} ${qr.size + margin * 2}`} width="176" height="176" shapeRendering="crispEdges"><rect width="100%" height="100%" fill="white" /><g fill="black">{cells}</g></svg>;
}

/** Revisioned channel operations are kept in memory; secrets are never stored. */
export function TelegramBotSettings({ refreshKey = 0 }: { refreshKey?: number }) {
  const [channel, setChannel] = useState<TelegramChannelStatus | null>(null);
  const [operation, setOperation] = useState<TelegramChannelOperation | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState("");
  const [statusError, setStatusError] = useState("");
  const [copyFailed, setCopyFailed] = useState(false);
  const [openFailed, setOpenFailed] = useState(false);
  const [notice, setNotice] = useState("");
  const [needsRefresh, setNeedsRefresh] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const [expired, setExpired] = useState(false);
  const [changingToken, setChangingToken] = useState(false);
  const [testResult, setTestResult] = useState<{ sent: boolean; text: string } | null>(null);
  const [groupLinkFailed, setGroupLinkFailed] = useState(false);
  const tokenInput = useRef<HTMLInputElement>(null);
  const alive = useRef(false);
  const mutating = useRef(false);
  const refreshing = useRef(false);
  const refreshPending = useRef(false);
  const version = useRef(0);
  const utilityRequests = useRef({ copy: 0, open: 0, group: 0 });

  const refresh = useCallback(async () => {
    refreshPending.current = true;
    if (!alive.current || mutating.current || refreshing.current) return;
    refreshing.current = true;
    const refreshOnce = async () => {
      const requestVersion = ++version.current;
      try {
        const result = await telegramChannelStatus();
        if (!alive.current || requestVersion !== version.current) return;
        if (!result.ok) { setChannel(null); setOperation(null); setStatusError(failureMessage(result.code)); return; }
        setChannel(result.value);
        setStatusError("");
        if (result.value.capabilities?.desktopTelegram !== 1) { setOperation(null); setNeedsRefresh(false); return; }
        const pending = result.value.pendingOperation;
        if (!pending) { setOperation(null); setNeedsRefresh(false); return; }
        const detail = await telegramChannelAction({ action: "operation-status", operationId: pending.operationId, expectedRevision: pending.revision });
        if (!alive.current || requestVersion !== version.current) return;
        if (!detail.ok) { setOperation(null); setNeedsRefresh(true); setStatusError(failureMessage(detail.code)); }
        else if ("operationId" in detail.value) { setOperation(withoutSpentCode(detail.value)); setNeedsRefresh(false); }
        else { setOperation(null); setNeedsRefresh(true); setStatusError("The channel status could not be understood. Retry."); }
      } catch {
        if (alive.current && requestVersion === version.current) { setChannel(null); setOperation(null); setStatusError("Could not check the Telegram channel. Retry when the local service is available."); }
      }
    };
    try {
      while (refreshPending.current && alive.current && !mutating.current) {
        refreshPending.current = false;
        await refreshOnce();
      }
    } finally { refreshing.current = false; }
  }, []);

  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; version.current += 1; };
  }, []);

  useEffect(() => { void refresh(); }, [refresh, refreshKey]);

  const connection = channel ? telegramConnection(channel) : null;
  // The service checks the bot in the background, so the answer comes with a later status.
  const checking = connection?.health === "checking";
  useEffect(() => {
    if (!operation && !channel?.pendingOperation && !checking) return;
    const timer = window.setInterval(() => void refresh(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [channel?.pendingOperation, checking, operation, refresh]);

  const pairing = operation?.pairing;
  useEffect(() => {
    utilityRequests.current.copy++;
    utilityRequests.current.open++;
    setCopyFailed(false);
    setOpenFailed(false);
  }, [operation?.operationId, pairing?.code]);

  useEffect(() => {
    setExpired(false);
    if (!pairing || (pairing.state !== "waiting-for-user" && pairing.state !== "waiting-for-confirmation" && pairing.state !== "waiting-for-group")) return;
    const delay = Math.max(0, pairing.expiresAt - Date.now());
    const timer = window.setTimeout(() => { setExpired(true); setOperation((old) => {
      if (!old?.pairing) return old;
      const { code: _code, ...rest } = old.pairing;
      return { ...old, pairing: { ...rest, state: "expired" } };
    }); }, delay);
    return () => window.clearTimeout(timer);
  }, [pairing?.expiresAt, pairing?.state, pairing?.code]);

  const perform = async (request: TelegramChannelRequest) => {
    if (mutating.current) return;
    mutating.current = true;
    // The new revision invalidates the in-flight read. Reconcile it after the action.
    if (refreshing.current) refreshPending.current = true;
    const requestVersion = ++version.current;
    setBusy(true);
    setActionError("");
    setNotice("");
    setTestResult(null);
    setGroupLinkFailed(false);
    try {
      const result = await telegramChannelAction(request);
      if (!alive.current || requestVersion !== version.current) return;
      if (!result.ok && request.action === "test") { setNeedsRefresh(true); setTestResult({ sent: false, text: testFailureMessage(result.code) }); }
      else if (!result.ok) { setOperation(null); setNeedsRefresh(true); setActionError(failureMessage(result.code)); }
      else if (request.action === "test" && "delivered" in result.value && result.value.delivered) setTestResult({ sent: true, text: connection?.groupTitle ? `Test message sent to ${connection.groupTitle}, General topic.` : "Test message sent to the General topic of the group." });
      else if (request.action === "disconnect" && "deleted" in result.value) { setOperation(null); setChangingToken(false); setNotice(result.value.remaining > 0 ? "Bot disconnected. Some topics could not be removed." : "Bot disconnected."); }
      else if ("operationId" in result.value && (result.value.state === "cancelled" || result.value.state === "connected")) { setOperation(null); }
      else if ("operationId" in result.value) { setChangingToken(false); setOperation(withoutSpentCode(result.value)); }
      else { setNeedsRefresh(true); setActionError("The result is uncertain. Refresh the channel status before retrying."); }
    } catch {
      if (alive.current && requestVersion === version.current && request.action === "test") { setNeedsRefresh(true); setTestResult({ sent: false, text: testFailureMessage("no-answer") }); }
      else if (alive.current && requestVersion === version.current) { setOperation(null); setNeedsRefresh(true); setActionError("The result is uncertain. Refresh the channel status before retrying."); }
    } finally {
      mutating.current = false;
      if (alive.current && requestVersion === version.current) {
        setBusy(false);
        if (request.action !== "operation-status" || refreshPending.current) void refresh();
      }
    }
  };
  const begin = (event: FormEvent) => {
    event.preventDefault();
    if (!tokenInput.current || !channel || mutating.current || needsRefresh || !(channel.revision === null || (Number.isSafeInteger(channel.revision) && (channel.revision ?? 0) > 0))) return;
    const token = tokenInput.current.value.trim();
    tokenInput.current.value = "";
    if (!token) { setActionError("Enter a bot token from BotFather."); return; }
    void perform({ action: "begin", token, expectedRevision: channel.revision ?? null });
  };
  const runOperation = (action: "operation-status" | "cancel" | "confirm-account" | "confirm") => {
    if (operation) void perform({ action, operationId: operation.operationId, expectedRevision: operation.revision });
  };
  const openGroup = async () => {
    if (!channel) return;
    const request = ++utilityRequests.current.group;
    let opened = false;
    try {
      const result = await telegramChannelAction({ action: "group-link", expectedRevision: channel.revision ?? null });
      if (result.ok && "link" in result.value && GROUP_LINK.test(result.value.link)) {
        await openExternal(result.value.link);
        opened = true;
      }
    } catch { /* Reported below. */ }
    if (alive.current && utilityRequests.current.group === request) setGroupLinkFailed(!opened);
  };
  const cancelTokenChange = () => {
    if (tokenInput.current) tokenInput.current.value = "";
    setChangingToken(false);
    setActionError("");
  };
  const copyCode = async (code: string) => {
    const request = ++utilityRequests.current.copy;
    try {
      await navigator.clipboard.writeText(code);
      if (alive.current && utilityRequests.current.copy === request) setCopyFailed(false);
    } catch {
      if (alive.current && utilityRequests.current.copy === request) setCopyFailed(true);
    }
  };
  const openPairingLink = async (link: string) => {
    const request = ++utilityRequests.current.open;
    try {
      await openExternal(link);
      if (alive.current && utilityRequests.current.open === request) setOpenFailed(false);
    } catch {
      if (alive.current && utilityRequests.current.open === request) setOpenFailed(true);
    }
  };
  const link = pairing?.state === "waiting-for-user" && !expired && pairing.expiresAt > Date.now() ? pairingLink(pairing.botUsername, pairing.code) : null;
  const available = channel?.capabilities?.desktopTelegram === 1;
  const configured = channel?.telegram.state === "connected" || channel?.telegram.state === "off";
  const revisionKnown = channel?.revision === null || (Number.isSafeInteger(channel?.revision) && (channel?.revision ?? 0) > 0);

  return <div className="telegram-bot-settings">
    <h3>Bot connection</h3>
    {available && configured ? <TelegramBotCard state={channel.telegram.state} reason={channel.telegram.reason} connection={connection} onOpenGroup={connection?.groupLink && revisionKnown ? () => void openGroup() : undefined} /> : null}
    {groupLinkFailed ? <p className="field-error" role="alert">Could not open the group. Open it in Telegram.</p> : null}
    {!available ? <p className="settings-row-help">Telegram pairing is unavailable until a compatible local service is running.</p> : null}
    {available && !revisionKnown ? <p className="field-error" role="alert">The channel revision is unavailable. Refresh before making changes.</p> : null}
    {available && !operation && channel.pendingOperation ? <p className="settings-row-help">Loading the pending pairing…</p> : null}
    {available && !operation && !channel.pendingOperation ? <>
      {configured && revisionKnown && !changingToken ? <div className="settings-actions telegram-bot-actions">
        {testResult ? <span role={testResult.sent ? "status" : "alert"} className={testResult.sent ? "telegram-test-result" : "telegram-test-result field-error"}>{testResult.text}</span> : null}
        <Button disabled={busy || needsRefresh || channel.telegram.state !== "connected"} onClick={() => void perform({ action: "test", expectedRevision: channel.revision ?? null })}>Test connection</Button>
        <Button disabled={busy || needsRefresh} onClick={() => { setTestResult(null); setActionError(""); setChangingToken(true); }}>Change bot token</Button>
      </div> : null}
      {!configured || changingToken ? <form onSubmit={begin}>
        <p className="settings-row-help">{configured ? "Paste a new token from BotFather. The current bot stays connected until you confirm the change." : "Connect a bot from BotFather to a Telegram forum."}</p>
        <label className="field"><span className="field-label">Bot token</span><input ref={tokenInput} type="password" autoComplete="off" spellCheck={false} required disabled={busy || needsRefresh || !revisionKnown} /></label>
        <div className="settings-actions">
          {configured ? <Button variant="ghost" type="button" disabled={busy} onClick={cancelTokenChange}>Cancel</Button> : null}
          <Button variant="primary" type="submit" disabled={busy || needsRefresh || !revisionKnown}>{configured ? "Check new token" : "Connect bot"}</Button>
        </div>
      </form> : null}
      {configured && revisionKnown && !changingToken ? <div className="telegram-bot-disconnect">
        <p className="settings-row-help">Disconnecting stops Telegram for all chats on this machine.</p>
        <Button disabled={busy || needsRefresh} onClick={() => setConfirmDisconnect(true)}>Disconnect</Button>
      </div> : null}
    </> : null}
    {available && operation ? <>
      {operation.state === "same-bot-ready" ? <p>Telegram verified the same bot. Confirm to replace its token and keep the current connection.</p> : null}
      {pairing?.state === "waiting-for-user" && !expired ? <>
        <p className="settings-row-help">Send this one-time code to the bot in a private chat. It expires in ten minutes.</p>
        {link ? <><PairingQr link={link} /><div className="settings-actions"><Button onClick={() => void openPairingLink(link)}>Open in Telegram</Button></div></> : <p className="settings-row-help">Open the bot in Telegram and send the code manually.</p>}
        {pairing.code ? <><p><strong>{pairing.code}</strong></p><Button onClick={() => void copyCode(pairing.code ?? "")}>Copy code</Button></> : null}
        {link && openFailed ? <p className="field-error" role="alert">Could not open Telegram. Send the code manually.</p> : null}
        {pairing.code && copyFailed ? <p className="field-error" role="alert">Could not copy the code. Enter it manually.</p> : null}
      </> : null}
      {pairing?.state === "waiting-for-confirmation" && pairing.userId !== undefined && !expired ? <><p>Telegram account ID: {pairing.userId}. Confirm that this is your account before connecting the group.</p><Button disabled={busy} onClick={() => runOperation("confirm-account")}>This is my account</Button></> : null}
      {(pairing?.state === "waiting-for-group" || pairing?.state === "ready") && !expired ? <>
        {pairing.state === "waiting-for-group" ? <>
          <p className="settings-row-help">Add the bot as an administrator in your forum and grant Manage Topics.</p>
          {pairing.forumCode ? <p className="settings-row-help">If the bot is already an administrator, send <code>/keryx_pair_forum{pairing.botUsername ? `@${pairing.botUsername}` : ""} {pairing.forumCode}</code> in the forum from the account you confirmed.</p> : null}
          {pairing.membership ? <p className="settings-row-help">{membershipStatus[pairing.membership.last]} Membership events received: {pairing.membership.received}.</p> : null}
        </> : null}
        {pairing.chatTitle ? <p style={{ overflowWrap: "anywhere" }}>Forum: {pairing.chatTitle}</p> : null}
        {pairing.problems.map((problem) => <p className="field-error" key={problem}>{problem}</p>)}
      </> : null}
      {pairing?.state === "expired" || expired ? <p className="field-error">The pairing expired. Cancel it and start again.</p> : null}
      {pairing?.state === "failed" ? <p className="field-error">Pairing failed. Cancel it and try again.</p> : null}
      {pairing?.state === "ready" && channel.telegram.state === "connected" ? <p className="settings-row-help">Connecting a different bot will interrupt existing remote sessions. Each chat must be attached to a new topic.</p> : null}
      <div className="settings-actions">
        {operation.state === "same-bot-ready" || (pairing?.state === "ready" && pairing.userId !== undefined && pairing.chatId !== undefined) ? <Button variant="primary" disabled={busy || needsRefresh} onClick={() => runOperation("confirm")}>Confirm connection</Button> : null}
        <Button disabled={busy} onClick={() => runOperation("operation-status")}>Check pairing</Button>
        <Button variant="ghost" disabled={busy} onClick={() => runOperation("cancel")}>Cancel pairing</Button>
      </div>
    </> : null}
    {actionError ? <p className="field-error" role="alert">{actionError}</p> : null}
    {channel?.lastActivationFailure && !channel.pendingOperation ? <p className="field-error" role="alert">Last connection attempt failed. {channel.lastActivationFailure.reason}</p> : null}
    {statusError ? <p className="field-error" role="alert">{statusError}</p> : null}
    {notice ? <p role="status">{notice}</p> : null}
    {!available || statusError || needsRefresh ? <Button variant="ghost" disabled={busy} onClick={() => void refresh()}>Retry channel status</Button> : null}
    {confirmDisconnect && channel && revisionKnown ? <Dialog title="Disconnect Telegram bot?" onClose={() => setConfirmDisconnect(false)} footer={<><Button onClick={() => setConfirmDisconnect(false)}>Cancel</Button><Button variant="primary" onClick={() => { setConfirmDisconnect(false); void perform({ action: "disconnect", expectedRevision: channel.revision ?? null }); }}>Disconnect bot</Button></>}><p>This disconnects Telegram for all chats and affects all connected topics on this machine.</p></Dialog> : null}
  </div>;
}
