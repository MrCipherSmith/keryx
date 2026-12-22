import { Button } from "../components/Button";
import { Badge, type Tone } from "../components/Status";
import type { TelegramConnection, TelegramConnectionHealth } from "../platform/telegramChannel";

type Problem = Exclude<TelegramConnectionHealth, "ok" | "checking">;

const problemText: Readonly<Record<Problem, string>> = {
  unreachable: "Telegram does not answer. Check the internet connection.",
  "token-rejected": "Telegram no longer accepts this bot's token. Change the bot token.",
  "bot-removed": "The bot is not in the group. Add it again as an administrator with Manage Topics.",
  "no-manage-topics": "The bot has no Manage Topics right. Make it an administrator with Manage Topics in the group settings.",
  "topics-off": "Topics are off in the group. Turn them on in the group settings.",
  conflict: "Another program uses this bot token. Stop it, then restart the local service.",
  "bot-in-use": "The assistant on this machine uses this bot. Create a second bot with BotFather, then use Change bot token here.",
  "not-running": "The bot is not running. Restart the local service.",
  unknown: "The service reports a problem this version of Desktop does not know. Update Desktop.",
};

const MAX_REASON_CHARS = 300;

function look(state: string, connection: TelegramConnection | null): { label: string; tone: Tone; problem?: string } {
  // An older service checks nothing: its word is repeated, and the card says that nothing was checked.
  if (!connection) return state === "connected" ? { label: "Connected", tone: "neutral" } : { label: "Not working", tone: "danger", problem: problemText["not-running"] };
  if (connection.health === "ok") return { label: "Connected", tone: "ok" };
  if (connection.health === "checking") return { label: "Checking…", tone: "neutral" };
  return { label: "Not working", tone: "danger", problem: problemText[connection.health] };
}

function writers(count: number): string {
  return count === 1 ? "1 Telegram account can write to this bot." : `${count} Telegram accounts can write to this bot.`;
}

// The saved mode is where a turn from Telegram starts in a terminal shell; the shell's own /mode wins once it was used.
// A turn from Telegram in a Desktop session always asks, whatever mode that session has.
const modeText: Readonly<Record<"ask" | "trust", string>> = {
  trust: "Trust mode: ordinary commands in the project run without a question. Dangerous ones still ask.",
  ask: "Ask mode: commands that need permission ask first.",
};

const modeScope = "This is the default for Telegram messages to terminal sessions, until /mode changes it there. Telegram messages to Desktop sessions always ask.";

/** Which bot this machine is connected to, in which group, and whether it works. */
export function TelegramBotCard({ state, reason, connection, onOpenGroup }: {
  state: string;
  reason?: string | undefined;
  connection: TelegramConnection | null;
  /** Absent when no link to the group can be built. */
  onOpenGroup?: (() => void) | undefined;
}) {
  const { label, tone, problem } = look(state, connection);
  // The service's own words help only where Desktop has no better ones.
  const detail = reason && (!connection || connection.health === "not-running") ? Array.from(reason).slice(0, MAX_REASON_CHARS).join("") : undefined;
  return <section aria-label="Connected bot">
    <div className="settings-row">
      <div className="settings-row-text telegram-bot-names">
        <div className="settings-row-title">{connection?.botUsername ? `@${connection.botUsername}` : "Bot name unknown"}</div>
        <p className="settings-row-help">Group: {connection?.groupTitle ?? "name unknown"}</p>
        {connection?.allowedUsers !== undefined ? <p className="settings-row-help">{writers(connection.allowedUsers)}</p> : null}
        {connection?.permissionMode ? <p className="settings-row-help">{modeText[connection.permissionMode]} {modeScope}</p> : null}
        {!connection ? <p className="settings-row-help">This local service does not report the bot, the group or their state. Update and restart it to see them.</p> : null}
        {problem ? <p className="field-error" role="alert">{problem}</p> : null}
        {detail ? <p className="settings-row-help">Service message: {detail}</p> : null}
      </div>
      <Badge tone={tone} role="status">{label}</Badge>
      {onOpenGroup ? <Button size="sm" onClick={onOpenGroup}>Open group</Button> : null}
    </div>
  </section>;
}
