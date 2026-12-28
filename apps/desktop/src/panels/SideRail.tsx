// Vertical side-panel group strip at the window's right edge (navigation Stage 3; the GitHub group since Stage 4).

import { useEffect } from "react";
import { Icon, type IconName } from "../components/Icon";
import { useOptionalGitHubWorkspace, type ReviewTabIndicator } from "../github/workspace";
import { usePrefs, type SideGroup } from "../lib/prefs";
import { closeSidePanel, SIDE_GROUP_RAIL_W, toggleSideGroup } from "./sideGroups";
import { useActivityRunning, useChangedFiles } from "./sideSlots";
import "../github/GitHubPanel.css";

const GROUPS: Array<{ id: Exclude<SideGroup, "github">; label: string; icon: IconName; shortcut?: string }> = [
  { id: "session", label: "Session", icon: "activity" },
  { id: "code", label: "Code", icon: "fileDiff" },
  { id: "terminal", label: "Terminal", icon: "terminal", shortcut: "Ctrl+`" },
  { id: "browser", label: "Browser", icon: "globe", shortcut: "⌘⇧B" },
  { id: "folios", label: "Folios", icon: "folio" },
];

/** What the GitHub button says about the Pull requests indicator, as the Pull requests tab said it before Stage 4. */
const INDICATOR_NOTICE: Record<Exclude<ReviewTabIndicator, null>, string> = {
  attention: "Review or changes requested",
  watching: "PR watcher is on",
};

export { SIDE_GROUP_RAIL_W };

/**
 * The always-visible group strip; Settings hides it with the panel. The GitHub button shows only inside a project
 * window's GitHub layer and only while GitHub is connected (§7.2, D3).
 */
export function SideRail({ visible = true }: { visible?: boolean }) {
  const prefs = usePrefs();
  const running = useActivityRunning();
  const changed = useChangedFiles();
  const github = useOptionalGitHubWorkspace();
  const connected = !!github?.connected;
  const accountState = github?.account.state;
  const githubOpen = prefs.sidePanel === "github";
  // §7.9: the GitHub group closes when GitHub stops being connected. While the account is read, a remembered GitHub group
  // is kept (and not drawn), so a window that opens on it shows it once the read settles connected.
  useEffect(() => {
    if (githubOpen && accountState !== undefined && accountState !== "loading" && !connected) closeSidePanel();
  }, [githubOpen, accountState, connected]);
  if (!visible) return null;

  const indicator = connected ? github?.pullsIndicator ?? null : null;
  const notice = indicator ? INDICATOR_NOTICE[indicator] : "";
  const githubTip = [githubOpen ? "Hide GitHub" : "Show GitHub", notice || undefined].filter(Boolean);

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
      {connected ? (
        <>
          <span className="side-group-sep" role="separator" />
          <button
            type="button"
            className={`side-group-btn${githubOpen ? " is-on" : ""}`}
            aria-pressed={githubOpen}
            // The indicator is in the name, as the counts are: the dot is only drawn (§7.9, DESIGN.md rule 7).
            aria-label={notice ? `GitHub, ${notice}` : "GitHub"}
            title={githubTip.join(" · ")}
            onClick={() => toggleSideGroup("github")}
          >
            <Icon name="github" size={16} />
            {indicator ? <span className="side-group-dot" data-indicator={indicator} aria-hidden="true" /> : null}
          </button>
        </>
      ) : null}
    </nav>
  );
}
