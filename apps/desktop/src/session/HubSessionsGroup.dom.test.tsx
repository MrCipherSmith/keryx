import { afterAll, beforeAll, beforeEach, expect, setSystemTime, test } from "bun:test";
import type { Root } from "react-dom/client";
import type { SessionInfo } from "../acp/types";
import { registerDom, unregisterDom } from "../test/dom";
import { HUB_SESSION_PULL, HUB_SESSIONS, HubSessions, type HubSessionRow } from "./hubSessions";
import type { HubSessionsAccess } from "./HubSessionsGroup";

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let groupModule: typeof import("./HubSessionsGroup");
let HubRestoreQuestion: typeof import("./HubRestoreQuestion").HubRestoreQuestion;
let SessionSidebar: typeof import("./SessionSidebar").SessionSidebar;
let createElement: typeof import("react").createElement;
let useState: typeof import("react").useState;

// One instant for the fixtures and for the clock the rows are drawn against: "just now" and "Today" do not depend
// on how long the run takes or on the day it runs.
const NOW = new Date("2026-03-10T12:00:00.000Z");
const now = NOW.toISOString();

beforeAll(async () => {
  setSystemTime(NOW);
  registerDom();
  const React = await import("react");
  const client = await import("react-dom/client");
  act = React.act as unknown as typeof act;
  createElement = React.createElement;
  useState = React.useState;
  groupModule = await import("./HubSessionsGroup");
  HubRestoreQuestion = (await import("./HubRestoreQuestion")).HubRestoreQuestion;
  SessionSidebar = (await import("./SessionSidebar")).SessionSidebar;
  host = document.createElement("div");
  document.body.append(host);
  root = client.createRoot(host);
});

afterAll(async () => {
  await act(() => root.unmount());
  await unregisterDom();
  setSystemTime();
});

beforeEach(async () => {
  // Each test starts from an unmounted group: nothing of the one before is on screen or in flight.
  await act(() => root.render(createElement("div")));
});

const row = (id: string, over: Partial<HubSessionRow> = {}): HubSessionRow => ({
  id,
  title: `Title ${id}`,
  ownerLabel: `Owner of ${id}`,
  visibility: "private",
  machineLabel: `machine-${id}`,
  projectPath: "/work/repo",
  syncedAt: now,
  git: { remote: "git.example.test/team/repo", branch: "trunk", head: "a".repeat(40), dirty: false },
  lineCount: 4,
  fromThisInstallation: false,
  ...over,
});

interface Sent {
  method: string;
  params: Record<string, unknown>;
  answer(value: unknown): Promise<void>;
}

interface Keryx {
  access: HubSessionsAccess;
  /** Points the window's store at another project over the same connection, as the session hook does. */
  moveTo(cwd: string): Promise<void>;
  sent: Sent[];
  opened: string[];
  /** The waits of the pulls sent, oldest first: calling one is the clock reaching it. */
  waits: (() => void)[];
  lists(): Sent[];
  pulls(): Sent[];
}

/** One keryx connection for a project: its requests are answered by the test, inside `act`. */
function keryx(cwd = "/work/here", extensions: readonly string[] = [HUB_SESSIONS, HUB_SESSION_PULL]): Keryx {
  const sent: Sent[] = [];
  const opened: string[] = [];
  const waits: (() => void)[] = [];
  const connection = {
    extensions,
    request: <T,>(method: string, params?: unknown) =>
      new Promise<T>((resolve) => {
        sent.push({ method, params: params as Record<string, unknown>, answer: (value) => act(async () => resolve(value as T)) });
      }),
  };
  const store = new HubSessions({
    opened: async (sessionId) => { opened.push(sessionId); },
    later: (run) => {
      waits.push(run);
      return () => {};
    },
  });
  // The window's owner points the store; the group only says when it is on screen.
  store.point(connection, cwd);
  return {
    sent,
    opened,
    waits,
    lists: () => sent.filter((s) => s.method === HUB_SESSIONS),
    pulls: () => sent.filter((s) => s.method === HUB_SESSION_PULL),
    moveTo: (next) => act(async () => store.point(connection, next)),
    access: { store },
  };
}

interface Draw {
  localIds?: readonly string[];
  /** The sidebar's search text. */
  query?: string;
  folded?: boolean;
  onToggle?: () => void;
  /** False draws the window without its sidebar: the question alone. */
  group?: boolean;
}

/** The group as the sidebar draws it: the rows that are not local and match the search. */
function Group({ k, extra }: { k: Keryx | null; extra: Draw }) {
  const store = k?.access.store ?? null;
  const [localIds] = useState(() => new Set(extra.localIds ?? []));
  const needle = (extra.query ?? "").trim().toLowerCase();
  const rows = groupModule.matchingHubRows(groupModule.useHubRows(store, localIds), needle);
  return createElement(groupModule.HubSessionsGroup, {
    hub: k?.access ?? null, rows, searching: needle.length > 0, folded: extra.folded ?? false, onToggle: extra.onToggle ?? (() => {}),
  });
}

/** The window: its sidebar's group (unless `group` is false) and the restore question it draws outside the sidebar. */
const draw = (k: Keryx | null, extra: Draw = {}): Promise<void> =>
  act(() =>
    root.render(
      createElement("div", null,
        extra.group === false ? null : createElement("ul", null, createElement(Group, { key: (extra.localIds ?? []).join(","), k, extra })),
        k === null ? null : createElement(HubRestoreQuestion, { store: k.access.store }),
      ),
    ),
  );

/** Draws the group for `k` and answers its list request with `rows`. */
async function drawLoaded(rows: HubSessionRow[], extra: Draw = {}): Promise<Keryx> {
  const k = keryx();
  await draw(k, extra);
  await k.sent[0]!.answer({ sessions: rows });
  return k;
}

const group = (): HTMLElement | null => host.querySelector(".hub-sessions");
const heading = (): HTMLButtonElement | null => host.querySelector(".hub-sessions .session-bucket");
const rowTitles = (): string[] => Array.from(host.querySelectorAll(".hub-session-item .session-item-title")).map((e) => e.textContent ?? "");
const rowButton = (title: string): HTMLButtonElement =>
  Array.from(host.querySelectorAll<HTMLButtonElement>(".hub-session-item")).find((b) => b.textContent?.includes(title)) as HTMLButtonElement;
/** The group's line on screen; null beside the rows and when folded, where the status is for a screen reader only. */
const line = (): string | null => host.querySelector(".hub-sessions-line:not(.is-quiet)")?.textContent ?? null;
const status = (): HTMLElement | null => host.querySelector('.hub-sessions [role="status"].hub-sessions-line');
const refresh = (): HTMLElement => host.querySelector('[aria-label="Refresh the sessions from the Hub"]') as HTMLElement;
const dialog = (): HTMLElement | null => host.querySelector('[role="dialog"]');
const buttonByText = (within: ParentNode, text: string): HTMLButtonElement =>
  Array.from(within.querySelectorAll("button")).find((b) => b.textContent?.trim() === text) as HTMLButtonElement;
const click = (button: HTMLElement): Promise<void> => act(async () => button.click());
const unmount = (): Promise<void> => act(() => root.render(createElement("div")));

test("hidden when keryx does not advertise both requests, or when there is no connection: nothing is drawn and nothing is asked", async () => {
  const onlyList = keryx("/work/here", [HUB_SESSIONS]);
  await draw(onlyList);
  expect(group()).toBeNull();
  expect(host.textContent).toBe("");
  expect(onlyList.sent).toEqual([]);
  await draw(null);
  expect(group()).toBeNull();
});

test("loading: the heading and one line while the list is asked for", async () => {
  const k = keryx();
  await draw(k);
  expect(heading()?.textContent).toContain("From Hub");
  expect(line()).toBe("Loading sessions from the Hub…");
  expect(host.querySelector(".hub-sessions-line")?.getAttribute("role")).toBe("status");
  expect(rowTitles()).toEqual([]);
  expect(k.sent.map((s) => [s.method, s.params])).toEqual([[HUB_SESSIONS, { cwd: "/work/here" }]]);
});

test("rows: title, owner, origin machine, synced time, and a marker on the shared one only", async () => {
  await drawLoaded([row("a"), row("b", { visibility: "project", syncedAt: "2020-01-02T03:04:05.000Z" }), row("c", { syncedAt: "2026-03-10T09:00:00.000Z", git: { remote: "", branch: "", head: "", dirty: false } })]);
  expect(line()).toBeNull();
  expect(rowTitles()).toEqual(["Title a", "Title b", "Title c"]);
  const a = rowButton("Title a");
  const b = rowButton("Title b");
  const c = rowButton("Title c");
  expect(c.querySelector(".hub-session-meta")?.textContent).toBe("Owner of c · machine-c");
  // The branch is on the row, not only in its tooltip.
  expect(a.querySelector(".hub-session-meta")?.textContent).toBe("Owner of a · machine-a · trunk");
  expect(b.querySelector(".hub-session-meta")?.textContent).toBe("Owner of b · machine-b · trunk");
  expect(a.querySelector(".session-item-time")?.textContent).toBe("just now");
  // An old row shows its date, a recent one how long ago, in the words the local rows use.
  expect(b.querySelector(".session-item-time")?.textContent).toBe(new Date("2020-01-02T03:04:05.000Z").toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }));
  expect(b.querySelector(".session-item-time")?.textContent).toContain("2020");
  expect(c.querySelector(".session-item-time")?.textContent).toBe(new Intl.RelativeTimeFormat(undefined, { numeric: "auto", style: "short" }).format(-3, "hour"));
  expect(c.querySelector(".session-item-time")?.textContent).toContain("3");
  // The marks sit on the second line, which has the row's full width, so the title keeps the first.
  expect(b.querySelector(".hub-session-second .hub-session-shared")).not.toBeNull();
  // The tooltip names the session too: a narrow sidebar cuts the title.
  expect(a.getAttribute("title")).toMatch(/^Title a\. Restore into this project\./);
  expect(a.querySelector(".hub-session-shared")).toBeNull();
  expect(b.querySelector(".hub-session-shared")?.textContent).toBe("shared");
  expect(b.querySelector(".hub-session-shared")?.getAttribute("title")).toBe("Shared with everyone who has access to the project");
  // The row says what choosing it does, and where the session was written.
  expect(a.getAttribute("title")).toContain("Restore");
  expect(a.getAttribute("title")).toContain("/work/repo");
});

test("empty: one line, no rows", async () => {
  await drawLoaded([]);
  expect(line()).toBe("No sessions on the Hub");
  expect(rowTitles()).toEqual([]);
});

test("unavailable: keryx's reason as one line, no rows", async () => {
  const k = keryx();
  await draw(k);
  await k.sent[0]!.answer({ unavailable: { reason: "token-missing", message: "No Hub token found in the environment variable KERYX_HUB_TOKEN. Set it to your personal Hub token and try again." } });
  expect(line()).toBe("No Hub token found in the environment variable KERYX_HUB_TOKEN. Set it to your personal Hub token and try again.");
  expect(host.querySelectorAll(".hub-sessions-line")).toHaveLength(1);
  expect(rowTitles()).toEqual([]);
});

test("a session that is already local is absent; the same Hub session from another installation is shown", async () => {
  await drawLoaded(
    [
      row("mine", { fromThisInstallation: true, localSessionId: "local-1" }),
      row("mine-trashed", { fromThisInstallation: true, localSessionId: "local-gone" }),
      row("theirs", { localSessionId: "local-1" }),
    ],
    { localIds: ["local-1"] },
  );
  expect(rowTitles()).toEqual(["Title mine-trashed", "Title theirs"]);

  // Every Hub session is one of the local ones: the group says so instead of claiming the Hub is empty.
  await draw(null);
  await drawLoaded([row("mine", { fromThisInstallation: true, localSessionId: "local-1" })], { localIds: ["local-1"] });
  expect(rowTitles()).toEqual([]);
  expect(line()).toBe("No other sessions on the Hub");
});

test("choosing a row pulls it, shows it busy, and then opens the session keryx returned", async () => {
  const k = await drawLoaded([row("a"), row("b")]);
  await click(rowButton("Title a"));
  expect(k.pulls().map((s) => s.params)).toEqual([{ cwd: "/work/here", hubSessionId: "a" }]);
  expect(rowButton("Title a").getAttribute("aria-busy")).toBe("true");
  expect(rowButton("Title a").querySelector('[aria-label="Restoring"]')).not.toBeNull();
  // No second restore beside it.
  expect(rowButton("Title b").disabled).toBe(true);
  expect(rowButton("Title b").getAttribute("aria-busy")).toBeNull();
  expect(k.opened).toEqual([]);

  await k.pulls()[0]!.answer({ sessionId: "restored-local-id" });
  expect(k.opened).toEqual(["restored-local-id"]);
  expect(rowButton("Title a").getAttribute("aria-busy")).toBeNull();
  expect(rowButton("Title b").disabled).toBe(false);
  expect(dialog()).toBeNull();
  expect(host.querySelector(".hub-session-note")).toBeNull();
});

test("a repository mismatch asks with both repositories; No opens nothing and sends nothing more, Yes sends the confirmed pull and opens", async () => {
  const k = await drawLoaded([row("a")]);
  await click(rowButton("Title a"));
  await k.pulls()[0]!.answer({ confirm: { recorded: "git.example.test/team/repo", current: "git.example.test/other/thing" } });
  expect(dialog()?.textContent).toContain("git.example.test/team/repo");
  expect(dialog()?.textContent).toContain("git.example.test/other/thing");
  expect(dialog()?.textContent).toContain("Title a");
  expect(rowButton("Title a").getAttribute("aria-busy")).toBe("true");

  await click(buttonByText(dialog()!, "Cancel"));
  expect(dialog()).toBeNull();
  expect(k.pulls()).toHaveLength(1);
  expect(k.opened).toEqual([]);
  expect(rowButton("Title a").getAttribute("aria-busy")).toBeNull();
  expect(host.querySelector(".hub-session-note")).toBeNull();

  await click(rowButton("Title a"));
  await k.pulls()[1]!.answer({ confirm: { recorded: "git.example.test/team/repo", current: "git.example.test/other/thing" } });
  const read = dialog()!.textContent ?? "";
  await click(buttonByText(dialog()!, "Restore here"));
  expect(dialog()).toBeNull();
  // The request carries exactly the two repositories the dialog named.
  const confirmed = (k.pulls()[2]!.params as { confirmRepositoryMismatch: { recorded: string; current: string } }).confirmRepositoryMismatch;
  expect(k.pulls()[2]!.params).toEqual({
    cwd: "/work/here", hubSessionId: "a", confirmRepositoryMismatch: { recorded: "git.example.test/team/repo", current: "git.example.test/other/thing" },
  });
  expect(read).toContain(confirmed.recorded);
  expect(read).toContain(confirmed.current);
  expect(k.opened).toEqual([]);
  await k.pulls()[2]!.answer({ sessionId: "restored-after-yes" });
  expect(k.opened).toEqual(["restored-after-yes"]);
});

test("a checkout of no known repository is named as such in the question", async () => {
  const k = await drawLoaded([row("a")]);
  await click(rowButton("Title a"));
  await k.pulls()[0]!.answer({ confirm: { recorded: "git.example.test/team/repo", current: null } });
  expect(dialog()?.textContent).toContain("git.example.test/team/repo");
  expect(dialog()?.textContent).toContain("not a checkout of a known repository");
  await click(buttonByText(dialog()!, "Cancel"));
});

test("a refused restore shows its reason at the row and opens nothing; choosing the row again tries again", async () => {
  const k = await drawLoaded([row("a"), row("b")]);
  await click(rowButton("Title a"));
  await k.pulls()[0]!.answer({ refused: { reason: "not-found", message: "Session not found or not shared with you." } });
  const note = host.querySelector(".hub-session-note");
  expect(note?.textContent).toBe("Session not found or not shared with you.");
  expect(note?.getAttribute("role")).toBe("alert");
  expect(note?.classList.contains("is-progress")).toBe(false);
  expect(note?.closest("li")?.querySelector(".session-item-title")?.textContent).toBe("Title a");
  expect(host.querySelectorAll(".hub-session-note")).toHaveLength(1);
  expect(k.opened).toEqual([]);
  expect(rowButton("Title a").disabled).toBe(false);

  await click(rowButton("Title a"));
  expect(host.querySelector(".hub-session-note")).toBeNull();
  expect(k.pulls()).toHaveLength(2);
  await k.pulls()[1]!.answer({ sessionId: "second-try" });
  expect(k.opened).toEqual(["second-try"]);
});

test("a pull answered while the group is off screen still opens the session; drawn again, the list is not asked for again and the row does not pull a second copy", async () => {
  const k = await drawLoaded([row("a"), row("b")]);
  await click(rowButton("Title a"));
  await unmount();
  await k.pulls()[0]!.answer({ sessionId: "restored-local-id" });
  expect(k.opened).toEqual(["restored-local-id"]);

  await draw(k);
  expect(k.lists()).toHaveLength(1);
  expect(rowTitles()).toEqual(["Title a", "Title b"]);
  expect(rowButton("Title a").getAttribute("aria-busy")).toBeNull();
  await click(rowButton("Title a"));
  expect(k.pulls()).toHaveLength(1);
  // Choosing it again shows the session that was restored.
  expect(k.opened).toEqual(["restored-local-id", "restored-local-id"]);
  expect(host.querySelector(".hub-session-note")).toBeNull();
});

test("drawn again while the pull is still in flight: the row is busy, choosing it sends nothing, and the answer opens the session", async () => {
  const k = await drawLoaded([row("a"), row("b")]);
  await click(rowButton("Title a"));
  await unmount();
  await draw(k);
  expect(k.lists()).toHaveLength(1);
  expect(rowButton("Title a").getAttribute("aria-busy")).toBe("true");
  expect(rowButton("Title b").disabled).toBe(true);
  await click(rowButton("Title a"));
  expect(k.pulls()).toHaveLength(1);
  await k.pulls()[0]!.answer({ sessionId: "restored-local-id" });
  expect(k.opened).toEqual(["restored-local-id"]);
  expect(rowButton("Title a").getAttribute("aria-busy")).toBeNull();
});

test("a refusal that arrives while the group is off screen is shown at its row when the group is drawn again", async () => {
  const k = await drawLoaded([row("a")]);
  await click(rowButton("Title a"));
  await unmount();
  await k.pulls()[0]!.answer({ refused: { reason: "not-found", message: "Session not found or not shared with you." } });
  await draw(k);
  expect(host.querySelector(".hub-session-note")?.textContent).toBe("Session not found or not shared with you.");
  expect(k.lists()).toHaveLength(1);
  expect(k.opened).toEqual([]);
});

test("FRONTEND-W13-001: a repository question that arrives while the sidebar is off screen is asked at once, and answered, without the group", async () => {
  const k = await drawLoaded([row("a")]);
  await click(rowButton("Title a"));
  // The sidebar leaves (collapsed, the floating one the pointer left, or switched to Archived); the window stays.
  await draw(k, { group: false });
  expect(group()).toBeNull();
  await k.pulls()[0]!.answer({ confirm: { recorded: "git.example.test/team/repo", current: null } });
  expect(k.pulls()).toHaveLength(1);
  expect(dialog()?.textContent).toContain("Title a");
  expect(dialog()?.textContent).toContain("git.example.test/team/repo");
  await click(buttonByText(dialog()!, "Restore here"));
  expect(dialog()).toBeNull();
  await k.pulls()[1]!.answer({ sessionId: "restored-after-yes" });
  expect(k.opened).toEqual(["restored-after-yes"]);
  expect(k.lists()).toHaveLength(1);
});

test("the group draws no dialog of its own: the question is the window's", async () => {
  const k = await drawLoaded([row("a")]);
  await click(rowButton("Title a"));
  await k.pulls()[0]!.answer({ confirm: { recorded: "git.example.test/team/repo", current: null } });
  expect(dialog()).not.toBeNull();
  expect(group()?.querySelector('[role="dialog"]')).toBeNull();
  await click(buttonByText(dialog()!, "Cancel"));
});

test("a project that is not connected to a Team Hub has no group, and drawing the sidebar again does not ask again", async () => {
  const k = keryx();
  await draw(k);
  await k.sent[0]!.answer({ unavailable: { reason: "not-connected", message: "This checkout (/work/here) is not connected to a Team Hub. Connect it with `keryx hub connect`." } });
  expect(group()).toBeNull();
  expect(host.textContent).toBe("");
  await unmount();
  await draw(k);
  expect(group()).toBeNull();
  expect(k.lists()).toHaveLength(1);
});

test("the end of a read is announced: one status region lives through loading, the rows, a refusal and a folded group", async () => {
  const k = keryx();
  await draw(k);
  const region = status();
  expect(region?.textContent).toBe("Loading sessions from the Hub…");
  await k.sent[0]!.answer({ sessions: [row("a"), row("b")] });
  // The same element, so a screen reader hears the change; beside the rows it is not drawn for the eye.
  expect(status()).toBe(region);
  expect(region?.textContent).toBe("2 sessions from the Hub");
  expect(region?.classList.contains("is-quiet")).toBe(true);
  await click(refresh());
  expect(status()).toBe(region);
  expect(region?.textContent).toBe("Loading sessions from the Hub…");
  expect(region?.classList.contains("is-quiet")).toBe(false);
  await k.sent[1]!.answer({ unavailable: { reason: "hub-unreachable", message: "The Hub did not answer." } });
  expect(status()).toBe(region);
  expect(region?.textContent).toBe("The Hub did not answer.");
  await draw(k, { folded: true });
  expect(status()?.textContent).toBe("The Hub did not answer.");
  expect(status()?.classList.contains("is-quiet")).toBe(true);
});

test("Refresh keeps keyboard focus while the list is read: it is aria-disabled, not disabled, and a second press asks nothing", async () => {
  const k = keryx();
  await draw(k);
  expect((refresh() as HTMLButtonElement).disabled).toBe(false);
  expect(refresh().getAttribute("aria-disabled")).toBe("true");
  await click(refresh());
  expect(k.lists()).toHaveLength(1);
  await k.sent[0]!.answer({ sessions: [row("a")] });
  expect(refresh().getAttribute("aria-disabled")).toBe("false");
  // Refresh and the fold button are siblings in one row, so neither lies on the other.
  expect(refresh().parentElement).toBe(heading()!.parentElement);
  expect(refresh().parentElement?.className).toBe("hub-sessions-head");
  await click(rowButton("Title a"));
  expect(refresh().getAttribute("aria-disabled")).toBe("true");
  await click(refresh());
  expect(k.lists()).toHaveLength(1);
  await k.pulls()[0]!.answer({ sessionId: "restored" });
});

test("a restored row carries a visible mark, and loses it when its Hub copy is newer", async () => {
  const k = await drawLoaded([row("a"), row("b")]);
  expect(host.querySelector(".hub-session-restored")).toBeNull();
  await click(rowButton("Title a"));
  await k.pulls()[0]!.answer({ sessionId: "first-copy" });
  expect(rowButton("Title a").querySelector(".hub-session-restored")?.textContent).toBe("restored");
  expect(rowButton("Title b").querySelector(".hub-session-restored")).toBeNull();
  await click(refresh());
  await k.lists()[1]!.answer({ sessions: [row("a", { lineCount: 9 }), row("b")] });
  expect(host.querySelector(".hub-session-restored")).toBeNull();
});

test("a list the Hub cut short, and rows this app could not read, are said under the rows", async () => {
  const k = keryx();
  await draw(k);
  await k.sent[0]!.answer({ sessions: [row("a"), { id: "unreadable" }], truncated: true });
  expect(Array.from(host.querySelectorAll(".hub-sessions-more")).map((e) => e.textContent)).toEqual([
    "The Hub holds more sessions than are listed here. See them all with keryx sessions list --hub.",
    "1 session on the Hub could not be read by this version of the app.",
  ]);
  await click(refresh());
  await k.lists()[1]!.answer({ sessions: [row("a")] });
  expect(host.querySelector(".hub-sessions-more")).toBeNull();
});

test("the notes are said without rows too: every listed session unreadable, and a cut list whose rows are all local", async () => {
  const more = (): string[] => Array.from(host.querySelectorAll(".hub-sessions-more")).map((e) => e.textContent ?? "");
  const k = keryx();
  await draw(k);
  await k.sent[0]!.answer({ sessions: [{ id: "unreadable" }, { id: "another" }] });
  expect(line()).toBe("No sessions on the Hub");
  expect(more()).toEqual(["2 sessions on the Hub could not be read by this version of the app."]);

  await draw(null);
  await drawLoaded([], { localIds: ["local-1"] });
  const cut = keryx();
  await draw(cut, { localIds: ["local-1"] });
  await cut.sent[0]!.answer({ sessions: [row("mine", { fromThisInstallation: true, localSessionId: "local-1" })], truncated: true });
  expect(rowTitles()).toEqual([]);
  expect(line()).toBe("No other sessions on the Hub");
  expect(more()).toEqual(["The Hub holds more sessions than are listed here. See them all with keryx sessions list --hub."]);
  // Folded, the group is its heading alone.
  await draw(cut, { localIds: ["local-1"], folded: true });
  expect(more()).toEqual([]);
});

test("a project connected to a Team Hub while the window was away gets its group when the window takes focus again", async () => {
  const notConnected = { unavailable: { reason: "not-connected", message: "This checkout is not connected to a Team Hub." } };
  const focus = (): Promise<void> => act(async () => { window.dispatchEvent(new Event("focus")); });
  const k = keryx();
  await draw(k);
  await k.sent[0]!.answer(notConnected);
  expect(group()).toBeNull();
  await focus();
  expect(k.lists()).toHaveLength(2);
  // Asked quietly: no group and no loading line while the answer is awaited, and none for the same answer.
  expect(group()).toBeNull();
  await focus();
  expect(k.lists()).toHaveLength(2);
  await k.lists()[1]!.answer(notConnected);
  expect(group()).toBeNull();
  await focus();
  await k.lists()[2]!.answer({ sessions: [row("a")] });
  expect(rowTitles()).toEqual(["Title a"]);
  // A list that is shown is not asked for again by a focus.
  await focus();
  expect(k.lists()).toHaveLength(3);
});

test("the search narrows the rows by title, owner or machine; a group with no match is not drawn", async () => {
  const k = await drawLoaded([row("a", { title: "Parser rewrite" }), row("b", { ownerLabel: "Parsival" }), row("c", { machineLabel: "build-box" })]);
  await draw(k, { query: "PARS" });
  expect(rowTitles()).toEqual(["Parser rewrite", "Title b"]);
  await draw(k, { query: "build", folded: true });
  expect(host.querySelector(".hub-sessions .session-bucket-count")?.textContent).toBe("1");
  await draw(k, { query: "nothing like it" });
  expect(group()).toBeNull();
  await draw(k, { query: " " });
  expect(rowTitles()).toEqual(["Parser rewrite", "Title b", "Title c"]);
  expect(k.lists()).toHaveLength(1);
});

test("another project in the same window: a new request for it, and the answer for the project before is not drawn", async () => {
  const k = keryx("/work/one");
  await draw(k);
  // The window's one state, pointed by its owner at the project it changed to.
  await k.moveTo("/work/two");
  expect(k.sent.map((s) => s.params)).toEqual([{ cwd: "/work/one" }, { cwd: "/work/two" }]);
  await k.sent[1]!.answer({ sessions: [row("two")] });
  await k.sent[0]!.answer({ sessions: [row("one"), row("one-more")] });
  expect(rowTitles()).toEqual(["Title two"]);
});

test("a restored row says it opens the restored copy; once the Hub copy is newer it says it restores, and choosing it pulls again", async () => {
  const k = await drawLoaded([row("a")]);
  expect(rowButton("Title a").getAttribute("title")).toMatch(/^Title a\. Restore into this project\. Written on machine-a in \/work\/repo/);
  await click(rowButton("Title a"));
  await k.pulls()[0]!.answer({ sessionId: "first-copy" });
  expect(rowButton("Title a").getAttribute("title")).toMatch(/^Title a\. Open the copy restored into this project\. Written on machine-a in \/work\/repo/);

  await click(host.querySelector('[aria-label="Refresh the sessions from the Hub"]') as HTMLElement);
  await k.lists()[1]!.answer({ sessions: [row("a", { syncedAt: "2026-03-10T12:00:30.000Z", lineCount: 7 })] });
  expect(rowButton("Title a").getAttribute("title")).toMatch(/^Title a\. Restore into this project\./);
  await click(rowButton("Title a"));
  expect(k.pulls()).toHaveLength(2);
  await k.pulls()[1]!.answer({ sessionId: "second-copy" });
  expect(k.opened).toEqual(["first-copy", "second-copy"]);
  expect(rowButton("Title a").getAttribute("title")).toMatch(/^Title a\. Open the copy restored into this project\./);
});

test("a pull keryx has not answered within the wait: the row says it is still restoring and sends nothing more, the other rows are free, and the late answer opens the session", async () => {
  const k = await drawLoaded([row("a"), row("b")]);
  await click(rowButton("Title a"));
  expect(k.waits).toHaveLength(1);
  await act(async () => k.waits[0]!());
  const note = host.querySelector(".hub-session-note");
  expect(note?.textContent).toBe("Still restoring: keryx has not answered yet.");
  expect(note?.getAttribute("role")).toBe("status");
  // Still running is not drawn as the failure a refusal is.
  expect(note?.classList.contains("is-progress")).toBe(true);
  expect(note?.closest("li")?.querySelector(".session-item-title")?.textContent).toBe("Title a");
  expect(rowButton("Title a").getAttribute("aria-busy")).toBe("true");
  expect(rowButton("Title a").querySelector('[aria-label="Restoring"]')).not.toBeNull();
  expect(rowButton("Title b").disabled).toBe(false);

  await click(rowButton("Title a"));
  expect(k.pulls()).toHaveLength(1);
  await k.pulls()[0]!.answer({ sessionId: "late-copy" });
  expect(k.opened).toEqual(["late-copy"]);
  expect(host.querySelector(".hub-session-note")).toBeNull();
  expect(rowButton("Title a").getAttribute("aria-busy")).toBeNull();
});

test("Refresh asks again; folding hides the rows and the lines, and asks through onToggle", async () => {
  const k = await drawLoaded([row("a")]);
  await click(host.querySelector('[aria-label="Refresh the sessions from the Hub"]') as HTMLElement);
  expect(k.sent.filter((s) => s.method === HUB_SESSIONS)).toHaveLength(2);
  expect(line()).toBe("Loading sessions from the Hub…");
  await k.sent[1]!.answer({ sessions: [row("a"), row("c")] });
  expect(rowTitles()).toEqual(["Title a", "Title c"]);

  let toggled = 0;
  await draw(k, { folded: true, onToggle: () => { toggled += 1; } });
  expect(heading()?.getAttribute("aria-expanded")).toBe("false");
  expect(rowTitles()).toEqual([]);
  expect(line()).toBeNull();
  // Drawn again for the same connection and project: no new request.
  expect(k.sent.filter((s) => s.method === HUB_SESSIONS)).toHaveLength(2);
  await click(heading()!);
  expect(toggled).toBe(1);
});

test("in the sidebar the group comes after the local groups, in the active view only, and is absent when the sidebar is given no Hub access", async () => {
  const sessions: SessionInfo[] = [
    { sessionId: "local-1", cwd: "/work/here", title: "Local one", updatedAt: now },
    { sessionId: "local-2", cwd: "/work/here", title: "Local archived", updatedAt: now, _meta: { keryx: { archivedAt: now } } },
  ];
  const sidebar = (hub: HubSessionsAccess | undefined) =>
    createElement(SessionSidebar, {
      sessions, marks: {}, loadingIds: [], currentId: "local-1", ready: true, canOrganize: true,
      onNew: () => {}, onLoad: () => {}, onShowSubagent: () => {}, onOpenArchive: () => {}, onCollapse: () => {}, onSetFlags: () => {}, onTrash: async () => true,
      ...(hub !== undefined ? { hub } : {}),
    });
  localStorage.removeItem("keryx.prefs.v1");
  const { setPrefs } = await import("../lib/prefs");
  await act(async () => setPrefs({ collapsedGroups: [] }));

  await act(() => root.render(sidebar(undefined)));
  expect(group()).toBeNull();

  const k = keryx();
  await act(() => root.render(sidebar(k.access)));
  await k.sent[0]!.answer({ sessions: [row("mine", { fromThisInstallation: true, localSessionId: "local-1" }), row("theirs")] });
  const buckets = Array.from(host.querySelectorAll(".session-list > li .session-bucket")).map((e) => e.textContent);
  expect(buckets).toEqual(["Today", "From Hub"]);
  // The local session is a local row; its Hub copy is not a second one.
  expect(Array.from(host.querySelectorAll(".session-item-title")).map((e) => e.textContent)).toEqual(["Local one", "Title theirs"]);

  // Folding goes through the sidebar's own stored set of folded groups.
  await click(heading()!);
  expect(rowTitles()).toEqual([]);
  expect(JSON.parse(localStorage.getItem("keryx.prefs.v1")!).collapsedGroups).toEqual(["From Hub"]);
  await click(heading()!);
  expect(rowTitles()).toEqual(["Title theirs"]);

  // A pull in flight outlives the switch to the Archived view, and the list is still there on the way back.
  const view = (name: string) => Array.from(host.querySelectorAll<HTMLElement>('[role="radio"]')).find((b) => b.textContent?.startsWith(name)) as HTMLElement;
  await click(rowButton("Title theirs"));
  await click(view("Archived"));
  expect(group()).toBeNull();
  await k.pulls()[0]!.answer({ sessionId: "restored-in-sidebar" });
  expect(k.opened).toEqual(["restored-in-sidebar"]);
  await click(view("Active"));
  expect(rowTitles()).toEqual(["Title theirs"]);
  expect(k.lists()).toHaveLength(1);
});

test("UIUX-W1-001: the sidebar's search narrows the Hub rows too, is offered for a machine with few local sessions and many Hub ones, and says no match only when nothing is listed", async () => {
  const sessions: SessionInfo[] = [{ sessionId: "local-1", cwd: "/work/here", title: "Local parser", updatedAt: now }];
  const sidebar = (hub: HubSessionsAccess) =>
    createElement(SessionSidebar, {
      sessions, marks: {}, loadingIds: [], currentId: "local-1", ready: true, canOrganize: true, hub,
      onNew: () => {}, onLoad: () => {}, onShowSubagent: () => {}, onOpenArchive: () => {}, onCollapse: () => {}, onSetFlags: () => {}, onTrash: async () => true,
    });
  localStorage.removeItem("keryx.prefs.v1");
  const { setPrefs } = await import("../lib/prefs");
  await act(async () => setPrefs({ collapsedGroups: [] }));
  const search = (): HTMLInputElement | null => host.querySelector('input[aria-label="Search sessions"]');
  const type = (text: string): Promise<void> => act(async () => {
    const input = search()!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const titles = (): string[] => Array.from(host.querySelectorAll(".session-item-title")).map((e) => e.textContent ?? "");
  const empty = (): string[] => Array.from(host.querySelectorAll(".sidebar-empty")).map((e) => e.textContent ?? "");

  const k = keryx();
  await act(() => root.render(sidebar(k.access)));
  // One local session and no Hub rows yet: no search box.
  expect(search()).toBeNull();
  await k.sent[0]!.answer({ sessions: [
    row("h1", { title: "Hub parser" }), row("h2", { title: "Hub lexer" }), row("h3"), row("h4"), row("h5"), row("h6", { ownerLabel: "Lexington" }),
  ] });
  // One local and six on the Hub: the box is there, though the local list alone would not show it.
  expect(search()).not.toBeNull();

  await type("parser");
  expect(titles()).toEqual(["Local parser", "Hub parser"]);
  expect(empty()).toEqual([]);

  // No local match: the Hub rows that match are listed, and nothing claims there is no match.
  await type("LEX");
  expect(titles()).toEqual(["Hub lexer", "Title h6"]);
  expect(empty()).toEqual([]);

  // Nothing matches anywhere: the line stands alone, not under a list of Hub sessions.
  await type("zzz");
  expect(titles()).toEqual([]);
  expect(group()).toBeNull();
  expect(empty()).toEqual(["No session matches “zzz”."]);

  await type("");
  expect(titles()).toHaveLength(7);
  expect(k.lists()).toHaveLength(1);
});
