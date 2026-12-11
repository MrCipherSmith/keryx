import { Icon } from "../components/Icon";
import { HUB_SHARE_IDLE, hubShareLabel, supportsHubShare, type HubShareView } from "./hubShare";

/** The part of the session hook the share's switch and notice read. */
export interface HubShareSource {
  extensions: readonly string[];
  state: { sessionId: string | null; hubShare?: HubShareView; held: boolean; loadingIds: readonly string[] };
  setHubShare(sessionId: string, on: boolean): Promise<void>;
  dismissHubShareNote(sessionId: string): void;
}

const NAME = "Share session to Team Hub";
const ABOUT = "Share this session to Team Hub: its messages become visible there and can be answered from there. Reasoning is never shared.";

/**
 * The shown session's Team Hub share in the title bar: one switch and the state keryx reports. The switch
 * only asks; what it shows changes when keryx says so. Nothing is drawn for a keryx that cannot share.
 */
export function HubShareControl({ s }: { s: HubShareSource }) {
  const sessionId = s.state.sessionId;
  if (!sessionId || !supportsHubShare(s.extensions)) return null;
  const share = s.state.hubShare ?? HUB_SHARE_IDLE;
  // Connecting and a lost connection are a share that is on: the switch then turns it off.
  const on = share.state !== "off";
  // The hook takes a command only for a session keryx holds that has no command of its own and is not being
  // replayed; in every other case the switch says so instead of dropping the click.
  const waiting = share.pending || s.state.loadingIds.includes(sessionId);
  const blocked = waiting || !s.state.held;
  return (
    <span className={`hub-share is-${share.state}`} role="group" aria-label="Team Hub sharing">
      {/* aria-disabled, not disabled: the switch keeps keyboard focus while its command is answered. */}
      <button type="button" className={`icon-btn titlebar-toggle${on ? " is-on" : ""}`} aria-pressed={on} aria-label={NAME} title={ABOUT}
        aria-disabled={blocked} aria-busy={waiting}
        onClick={() => { if (!blocked) void s.setHubShare(sessionId, !on); }}>
        <Icon name="external" size={15} />
      </button>
      <span className="hub-share-state" role="status" title={ABOUT}>{hubShareLabel(share)}</span>
    </span>
  );
}

/** The last switch command's answer when it did not do what was asked, for the shown session. */
export function HubShareNotice({ s }: { s: HubShareSource }) {
  const sessionId = s.state.sessionId;
  const note = s.state.hubShare?.note;
  if (!sessionId || !note) return null;
  return (
    <div className="session-banners">
      <div className="inline-banner tone-warn" role="status">
        <Icon name="alert" size={14} />
        <span>{note}</span>
        <button className="icon-btn icon-btn-sm" onClick={() => s.dismissHubShareNote(sessionId)} aria-label="Dismiss" title="Dismiss">
          <Icon name="x" size={12} />
        </button>
      </div>
    </div>
  );
}
