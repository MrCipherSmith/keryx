// The row under a finished turn: copy its reply, hear its recap, and what the turn spent in tokens.
// The recap, once written, stays under the row as a collapsed quote (as Helyx posts it in Telegram).

import { useEffect, useState } from "react";
import { IconButton } from "../components/Button";
import { Icon } from "../components/Icon";
import { Spinner } from "../components/ui";
import { copyText, formatTokens, relativeTime } from "../lib/format";
import type { TurnUsage } from "./reducer";

export type TurnPlayback = "idle" | "preparing" | "playing";

export interface TurnFooterProps {
  /** The messages the turn ended on; without them there is nothing to copy or hear. */
  reply: string | null;
  /** Its tokens, for a turn run in this window. */
  usage?: TurnUsage | undefined;
  /** Hearing the reply; absent where it cannot be read aloud. */
  voice?: { state: TurnPlayback; onPlay: () => void; onStop: () => void } | undefined;
  /** The spoken recap, once one was written for this turn. */
  recap?: string | undefined;
  now?: number;
}

/** "12.4k in · 1.2k out · 10.1k cached": cache counts are parts of the input, so they are named, not added. */
export function turnTokensText(u: TurnUsage): string {
  const parts = [`${formatTokens(u.inputTokens)} in`, `${formatTokens(u.outputTokens)} out`];
  const cached = (u.cacheReadTokens ?? 0) + (u.cacheWriteTokens ?? 0);
  if (cached > 0) parts.push(`${formatTokens(cached)} cache`);
  return parts.join(" · ");
}

function turnTokensTitle(u: TurnUsage): string {
  const lines = [`Input: ${u.inputTokens.toLocaleString()} tokens`];
  if (u.cacheReadTokens !== undefined) lines.push(`  of which read from the prompt cache: ${u.cacheReadTokens.toLocaleString()}`);
  if (u.cacheWriteTokens !== undefined) lines.push(`  of which written to the prompt cache: ${u.cacheWriteTokens.toLocaleString()}`);
  if (u.cacheReadTokens === undefined && u.cacheWriteTokens === undefined) lines.push("  (this keryx does not report the cache)");
  lines.push(`Output: ${u.outputTokens.toLocaleString()} tokens`);
  return lines.join("\n");
}

export function TurnFooter({ reply, usage, voice, recap, now }: TurnFooterProps) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(t);
  }, [copied]);
  if (!reply && !usage) return null;
  const at = usage ? new Date(usage.at).toISOString() : null;
  return (
    <div className="turn-footer">
      <div className="turn-footer-row">
        {reply ? (
          <IconButton size="sm" label={copied ? "Copied" : "Copy reply"} title={copied ? "Copied" : "Copy reply"}
            onClick={() => void copyText(reply).then((ok) => setCopied(ok))}>
            <Icon name={copied ? "check" : "copy"} size={14} />
          </IconButton>
        ) : null}
        {reply && voice ? (
          voice.state === "idle" ? (
            <IconButton size="sm" label="Read the recap aloud" title="Read the recap aloud" onClick={voice.onPlay}>
              <Icon name="speaker" size={14} />
            </IconButton>
          ) : (
            <IconButton size="sm" label={voice.state === "preparing" ? "Writing the recap; stop" : "Stop reading"}
              title={voice.state === "preparing" ? "Writing the recap…" : "Stop reading"} aria-pressed="true" className="is-active" onClick={voice.onStop}>
              {voice.state === "preparing" ? <Spinner /> : <Icon name="stop" size={14} />}
            </IconButton>
          )
        ) : null}
        {usage ? (
          <span className="turn-footer-meta">
            <span className="turn-tokens" title={turnTokensTitle(usage)}>{turnTokensText(usage)}</span>
            {at ? <time dateTime={at} title={new Date(usage.at).toLocaleString()}>{relativeTime(at, now)}</time> : null}
          </span>
        ) : null}
      </div>
      {recap ? (
        <details className="turn-recap">
          <summary><Icon name="speaker" size={12} /> Recap</summary>
          <p>{recap}</p>
        </details>
      ) : null}
    </div>
  );
}
