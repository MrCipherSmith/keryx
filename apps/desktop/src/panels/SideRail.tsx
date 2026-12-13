// Vertical side-panel group strip at the window's right edge (navigation Stage 3). GitHub lands in Stage 4.

import { Icon, type IconName } from "../components/Icon";
import { usePrefs, type SideGroup } from "../lib/prefs";
import { SIDE_GROUP_RAIL_W, toggleSideGroup } from "./sideGroups";
import { useActivityRunning, useChangedFiles } from "./sideSlots";

const GROUPS: Array<{ id: Exclude<SideGroup, "github">; label: string; icon: IconName; shortcut?: string }> = [
  { id: "session", label: "Session", icon: "activity" },
  { id: "code", label: "Code", icon: "fileDiff" },
  { id: "terminal", label: "Terminal", icon: "terminal", shortcut: "Ctrl+`" },
  { id: "browser", label: "Browser", icon: "globe", shortcut: "⌘⇧B" },
];

export { SIDE_GROUP_RAIL_W };

/** The always-visible group strip; Settings hides it with the panel. */
export function SideRail({ visible = true }: { visible?: boolean }) {
  const prefs = usePrefs();
  const running = useActivityRunning();
  const changed = useChangedFiles();
  if (!visible) return null;

  return (
    <nav
      className="side-group-rail"
      aria-label="Side panel groups"
      style={{ width: SIDE_GROUP_RAIL_W } as React.CSSProperties}
    >
      {GROUPS.map((g) => {
        const on = prefs.sidePanel === g.id;
        const count = g.id === "session" ? running : g.id === "code" ? changed : 0;
        const countLabel =
          g.id === "session" && running > 0
            ? `${running} running`
            : g.id === "code" && changed > 0
              ? `${changed} changed files`
              : "";
        const tipBits = [
          on ? `Hide ${g.label}` : `Show ${g.label}`,
          g.shortcut,
          countLabel || undefined,
        ].filter(Boolean);
        return (
          <button
            key={g.id}
            type="button"
            className={`side-group-btn${on ? " is-on" : ""}`}
            aria-pressed={on}
            // The name carries the count: an aria-label replaces the button's content, so a counter only in the
            // content would never be read (§7.9).
            aria-label={countLabel ? `${g.label}, ${countLabel}` : g.label}
            title={tipBits.join(" · ")}
            onClick={() => toggleSideGroup(g.id)}
          >
            <Icon name={g.icon} size={16} />
            {count > 0 ? (
              <span className="side-group-count" aria-hidden="true">
                {count > 99 ? "99+" : count}
              </span>
            ) : null}
          </button>
        );
      })}
    </nav>
  );
}
