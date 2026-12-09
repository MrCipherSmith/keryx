import { describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { SessionUpdate } from "../acp/types";
import { initialState, reducer, shownView, type Action, type RoutedUpdate, type WindowState } from "./reducer";
import {
  SESSION_SYNC,
  readSessionSyncState,
  sessionSyncLabel,
  sessionSyncTitle,
  supportsSessionSync,
  type SessionSyncState,
  type SessionSyncView,
} from "./sessionSync";
import { SessionSyncNotice, SessionSyncStatus } from "./SessionSyncStatus";

const u = (x: Record<string, unknown>) => x as unknown as SessionUpdate;
const sync = (sessionSync: unknown) => u({ sessionUpdate: SESSION_SYNC, sessionSync });
const routed = (sessionId: string, update: SessionUpdate): RoutedUpdate => ({ sessionId, update, at: 1 });
const run = (s: WindowState, ...actions: Action[]) => actions.reduce(reducer, s);
const said = (s: WindowState, sessionId: string, ...states: unknown[]) =>
  run(s, { t: "updates", updates: states.map((state) => routed(sessionId, sync(state))) });
const view = (state: SessionSyncState, reason: string | null = null, message: string | null = null): SessionSyncView => ({ state, reason, message });

const STATES: readonly SessionSyncState[] = ["none", "pending", "synced", "retrying", "failing", "blocked", "stopped"];
const FAILING_PLAIN = "failing (not-found): The Hub does not know this session.";
const FAILING_LINE = "Session sync: failing (not-found): The Hub does not know this session.";

/** A window holding s1 (shown) and s2. */
const twoHeld = run(
  { ...initialState, phase: "ready" },
  { t: "created", sessionId: "s1", show: true },
  { t: "created", sessionId: "s2", show: false },
);

describe("reading a _keryx/session_sync update", () => {
  test("every state keryx sends is read, with its reason and message", () => {
    for (const state of STATES) expect(readSessionSyncState(sync({ state }))).toEqual(view(state));
    expect(readSessionSyncState(sync({ state: "failing", reason: "not-found", message: FAILING_LINE }))).toEqual(view("failing", "not-found", FAILING_LINE));
  });

  test("another update, a malformed one and an unknown state are ignored", () => {
    expect(readSessionSyncState(u({ sessionUpdate: "_keryx/hub_share", sessionSync: { state: "synced" } }))).toBeNull();
    expect(readSessionSyncState(u({ sessionUpdate: SESSION_SYNC }))).toBeNull();
    expect(readSessionSyncState(sync("synced"))).toBeNull();
    expect(readSessionSyncState(sync(null))).toBeNull();
    expect(readSessionSyncState(sync({}))).toBeNull();
    expect(readSessionSyncState(sync({ state: "paused" }))).toBeNull();
    expect(readSessionSyncState(sync({ state: 3 }))).toBeNull();
    // An inherited name is not a state.
    expect(readSessionSyncState(sync({ state: "toString" }))).toBeNull();
  });

  test("a reason or message that is not text is dropped, the state is kept", () => {
    expect(readSessionSyncState(sync({ state: "blocked", reason: 7, message: { text: "x" } }))).toEqual(view("blocked"));
    expect(readSessionSyncState(sync({ state: "blocked", reason: "", message: "" }))).toEqual(view("blocked"));
  });

  test("the extension is what turns the indicator on", () => {
    expect(supportsSessionSync(["_keryx/info", SESSION_SYNC])).toBe(true);
    expect(supportsSessionSync(["_keryx/info", "_keryx/hub_share"])).toBe(false);
    expect(supportsSessionSync([])).toBe(false);
  });
});

describe("the label and its tooltip", () => {
  test("nothing for none, a quiet word for pending and synced, the state for a problem", () => {
    expect(STATES.map((state) => sessionSyncLabel(view(state)))).toEqual(["", "Hub sync pending", "Hub synced", "Hub sync retrying", "Hub sync failing", "Hub sync blocked", "Hub sync stopped"]);
  });

  test("the lead the label already says and the backticks around a command are not shown", () => {
    expect(sessionSyncTitle(view("blocked", "token-missing", "Session sync: blocked (token-missing): run `keryx sessions sync` again."))).toBe(
      "blocked (token-missing): run keryx sessions sync again.",
    );
  });

  test("a problem's tooltip is keryx's line, else its reason code, else the label; a quiet state explains itself", () => {
    expect(sessionSyncTitle(view("failing", "not-found", FAILING_LINE))).toBe(FAILING_PLAIN);
    expect(sessionSyncTitle(view("blocked", "token-missing"))).toBe("token-missing");
    expect(sessionSyncTitle(view("stopped"))).toBe("Hub sync stopped");
    expect(sessionSyncTitle(view("retrying", "transport", "Session sync: retrying (transport)"))).toBe("retrying (transport)");
    expect(sessionSyncTitle(view("synced"))).toBe("This session's history is copied to the Team Hub.");
    expect(sessionSyncTitle(view("pending"))).toBe("This session's history is waiting to be copied to the Team Hub.");
    // A quiet state never shows a stale reason.
    expect(sessionSyncTitle(view("synced", "transport", "old"))).toBe("This session's history is copied to the Team Hub.");
  });
});

describe("the reducer", () => {
  test("a session shows no sync state until keryx reports one, and each report replaces the last", () => {
    expect(shownView(twoHeld).sessionSync).toBeUndefined();
    const failing = said(twoHeld, "s1", { state: "pending" }, { state: "failing", reason: "not-found", message: FAILING_LINE });
    expect(shownView(failing).sessionSync).toEqual(view("failing", "not-found", FAILING_LINE));
    expect(shownView(said(failing, "s1", { state: "synced" })).sessionSync).toEqual(view("synced"));
  });

  test("an unchanged report, an unknown state and a malformed update change nothing; a new reason in the same state does", () => {
    const blocked = said(twoHeld, "s1", { state: "blocked", reason: "token-missing" });
    expect(said(blocked, "s1", { state: "blocked", reason: "token-missing" })).toBe(blocked);
    expect(said(blocked, "s1", { state: "paused" })).toBe(blocked);
    expect(run(blocked, { t: "updates", updates: [routed("s1", u({ sessionUpdate: SESSION_SYNC }))] })).toBe(blocked);
    expect(shownView(said(blocked, "s1", { state: "blocked", reason: "token-rejected" })).sessionSync?.reason).toBe("token-rejected");
    // The same state and reason with another message is a change too.
    const reworded = said(blocked, "s1", { state: "blocked", reason: "token-missing", message: "new" });
    expect(reworded).not.toBe(blocked);
    expect(shownView(reworded).sessionSync?.message).toBe("new");
  });

  test("the state is per session: the shown one never shows another session's", () => {
    const s = said(twoHeld, "s2", { state: "stopped", reason: "session-deleted" });
    expect(shownView(s).sessionSync).toBeUndefined();
    expect(s.convs["s2"]?.sessionSync?.state).toBe("stopped");
    expect(shownView(run(s, { t: "show", sessionId: "s2" })).sessionSync?.state).toBe("stopped");
    expect(shownView(run(s, { t: "show", sessionId: "s2" }, { t: "show", sessionId: "s1" })).sessionSync).toBeUndefined();
  });

  test("a lost connection shows none, and the state keryx re-sends during the reload is shown again", () => {
    const failing = said(twoHeld, "s1", { state: "failing", reason: "not-found" });
    const lost = run(failing, { t: "connectionReset" });
    expect(lost.convs["s1"]?.sessionSync).toBeUndefined();
    // Not held: a report for it is not taken.
    expect(said(lost, "s1", { state: "synced" }).convs["s1"]?.sessionSync).toBeUndefined();
    const reloaded = run(lost,
      { t: "loadStart", sessionId: "s1" },
      { t: "updates", updates: [routed("s1", sync({ state: "failing", reason: "not-found" }))] },
      { t: "loadDone", sessionId: "s1", show: true },
    );
    expect(shownView(reloaded).sessionSync).toEqual(view("failing", "not-found"));
  });
});

describe("the title-bar element", () => {
  const html = (sessionSync: SessionSyncView | undefined, options: { extensions?: readonly string[]; sessionId?: string | null } = {}): string =>
    renderToStaticMarkup(createElement(SessionSyncStatus, {
      s: {
        extensions: options.extensions ?? [SESSION_SYNC],
        state: { sessionId: options.sessionId === undefined ? "s1" : options.sessionId, ...(sessionSync ? { sessionSync } : {}) },
      },
    }));

  test("nothing is drawn for none, for a session with no report, for no session and for a keryx without the extension", () => {
    expect(html(view("none"))).toBe("");
    expect(html(undefined)).toBe("");
    expect(html(view("failing", "not-found"), { sessionId: null })).toBe("");
    expect(html(view("failing", "not-found"), { extensions: ["_keryx/hub_share"] })).toBe("");
  });

  test("a quiet word for pending and synced", () => {
    expect(html(view("pending"))).toBe(
      '<span class="session-sync-state is-pending" role="status" title="This session&#x27;s history is waiting to be copied to the Team Hub.">Hub sync pending</span>',
    );
    expect(html(view("synced"))).toContain(">Hub synced</span>");
  });

  test("a problem shows its state, with the reason as the tooltip and in the accessible name, and takes no tab stop", () => {
    expect(html(view("failing", "not-found", FAILING_LINE))).toBe(
      `<span class="session-sync-state is-failing" role="status" title="${FAILING_PLAIN}" aria-label="Hub sync failing: ${FAILING_PLAIN}">Hub sync failing</span>`,
    );
    expect(html(view("blocked", "token-missing"))).toBe('<span class="session-sync-state is-blocked" role="status" title="token-missing" aria-label="Hub sync blocked: token-missing">Hub sync blocked</span>');
    expect(html(view("retrying", "transport"))).toContain('class="session-sync-state is-retrying"');
    expect(html(view("stopped", "session-deleted"))).toContain(">Hub sync stopped</span>");
  });

  test("a problem with neither reason nor message is named once: the label is not said twice", () => {
    expect(html(view("stopped"))).toBe('<span class="session-sync-state is-stopped" role="status" title="Hub sync stopped">Hub sync stopped</span>');
    expect(html(view("stopped"))).not.toContain("aria-label");
  });

  test("it is a status and no control: one span, no button, no tab stop that would show a sighted person nothing", () => {
    const markup = STATES.map((state) => html(view(state, "code"))).join("");
    expect(markup).not.toContain("<button");
    expect(markup).not.toContain("tabindex");
    expect(markup.match(/role="status"/g)).toHaveLength(STATES.length - 1);
  });

  test("the stylesheet gives the word a readable colour, keeps it on one line and warns for failing, blocked and stopped", async () => {
    const css = ((await import("../styles.css", { with: { type: "text" } })) as unknown as { default: string }).default;
    expect(declarations(css, ".session-sync-state")).toEqual({ "font-size": "var(--fs-sm)", color: "var(--fg-muted)", "white-space": "nowrap" });
    expect(declarations(css, ".session-sync-state.is-failing, .session-sync-state.is-blocked, .session-sync-state.is-stopped")).toEqual({ color: "var(--warn)" });
    // The other Hub words of 11-12px are information too: none uses the colour that is under 4.5:1 in the light theme.
    for (const selector of [".hub-share-state", ".hub-session-meta", ".hub-session-item .session-item-time", ".hub-session-note.is-progress"]) {
      expect(declarations(css, selector).color).toBe("var(--fg-muted)");
    }
    // Refresh is a 24px target in the fold button's row, not a 20px one laid over it.
    expect(declarations(css, ".hub-sessions-refresh")).toMatchObject({ width: "24px", height: "24px" });
    expect(declarations(css, ".hub-sessions-refresh").position).toBeUndefined();
    expect(declarations(css, ".hub-sessions-head").display).toBe("flex");
  });
});

/** The declarations of the rule with exactly this selector, whatever their order and spacing. */
function declarations(css: string, selector: string): Record<string, string> {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
  const body = new RegExp(`(?:^|[}/])\\s*${escaped}\\s*\\{([^}]*)\\}`, "m").exec(css)?.[1];
  if (body === undefined) throw new Error(`no rule for ${selector}`);
  return Object.fromEntries(body.split(";").map((part) => part.trim()).filter(Boolean).map((part) => {
    const colon = part.indexOf(":");
    return [part.slice(0, colon).trim(), part.slice(colon + 1).trim()];
  }));
}

describe("the notice under the title bar", () => {
  const source = (sessionSync: SessionSyncView | undefined, sessionId: string | null = "s1", extensions: readonly string[] = [SESSION_SYNC]) =>
    ({ extensions, state: { sessionId, ...(sessionSync ? { sessionSync } : {}) } });
  const html = (...args: Parameters<typeof source>): string => renderToStaticMarkup(createElement(SessionSyncNotice, { s: source(...args) }));

  test("failing, blocked and stopped say why and what to do in text a person reads without hovering", () => {
    const failing = html(view("failing", "not-found", FAILING_LINE));
    expect(failing).toContain('class="inline-banner tone-warn session-sync-notice" role="status"');
    expect(failing).toContain(`<span>Hub sync failing: ${FAILING_PLAIN}</span>`);
    expect(failing).toContain('aria-label="Dismiss"');
    expect(html(view("blocked", "token-missing", "Session sync: blocked (token-missing): run `keryx sessions sync` again."))).toContain(
      "<span>Hub sync blocked: blocked (token-missing): run keryx sessions sync again.</span>",
    );
    // With no reason and no line from keryx the state is said once.
    expect(html(view("stopped"))).toContain("<span>Hub sync stopped</span>");
  });

  test("nothing for a sync that runs or retries on its own, for no session, and for a keryx without the extension", () => {
    for (const state of ["none", "pending", "synced", "retrying"] as const) expect(html(view(state, "transport", "Session sync: retrying (transport)"))).toBe("");
    expect(html(undefined)).toBe("");
    expect(html(view("failing", "not-found"), null)).toBe("");
    expect(html(view("failing", "not-found"), "s1", ["_keryx/hub_share"])).toBe("");
  });
});
