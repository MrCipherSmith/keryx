import { Icon } from "../components/Icon";
import { HUB_SHARE_IDLE, HUB_SHARE_LABEL, supportsHubShare, type HubShareView } from "./hubShare";

/** The part of the session hook the share's switch and notice read. */
export interface HubShareSource {
  extensions: readonly string[];
  state: { sessionId: string | null; hubShare?: HubShareView };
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
  return (
    <span className={`hub-share is-${share.state}`} role="group" aria-label="Team Hub sharing">
      {/* aria-disabled, not disabled: the switch keeps keyboard focus while its command is answered. */}
      <button type="button" className={`icon-btn titlebar-toggle${on ? " is-on" : ""}`} aria-pressed={on} aria-label={NAME} title={ABOUT}
        aria-disabled={share.pending} aria-busy={share.pending}
        onClick={() => { if (!share.pending) void s.setHubShare(sessionId, !on); }}>
        <Icon name="external" size={15} />
      </button>
      <span className="hub-share-state" role="status" title={ABOUT}>{HUB_SHARE_LABEL[share.state]}</span>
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
