import { afterAll, beforeAll, beforeEach, expect, setSystemTime, test } from "bun:test";
import type { Root } from "react-dom/client";
import type { SessionInfo } from "../acp/types";
import { registerDom, unregisterDom } from "../test/dom";
import { HUB_SESSION_PULL, HUB_SESSIONS, HubSessions, type HubSessionRow } from "./hubSessions";
import type { HubSessionsAccess } from "./HubSessionsGroup";

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let HubSessionsGroup: typeof import("./HubSessionsGroup").HubSessionsGroup;
let SessionSidebar: typeof import("./SessionSidebar").SessionSidebar;
let createElement: typeof import("react").createElement;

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
  HubSessionsGroup = (await import("./HubSessionsGroup")).HubSessionsGroup;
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
  return {
    sent,
    opened,
    waits,
    lists: () => sent.filter((s) => s.method === HUB_SESSIONS),
    pulls: () => sent.filter((s) => s.method === HUB_SESSION_PULL),
    access: {
      extensions,
      cwd,
      request: <T,>(method: string, params?: unknown) =>
        new Promise<T>((resolve) => {
          sent.push({ method, params: params as Record<string, unknown>, answer: (value) => act(async () => resolve(value as T)) });
        }),
      store: new HubSessions({
        opened: async (sessionId) => { opened.push(sessionId); },
        later: (run) => {
          waits.push(run);
          return () => {};
        },
      }),
    },
  };
}

interface Draw {
  localIds?: readonly string[];
  folded?: boolean;
  onToggle?: () => void;
}

const draw = (k: Keryx | null, extra: Draw = {}): Promise<void> =>
  act(() =>
    root.render(
      createElement("ul", null, createElement(HubSessionsGroup, {
        hub: k?.access ?? null,
        localIds: extra.localIds ?? [],
        folded: extra.folded ?? false,
        onToggle: extra.onToggle ?? (() => {}),
      })),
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
const line = (): string | null => host.querySelector(".hub-sessions-line")?.textContent ?? null;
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
  await drawLoaded([row("a"), row("b", { visibility: "project", syncedAt: "2020-01-02T03:04:05.000Z" })]);
  expect(line()).toBeNull();
  expect(rowTitles()).toEqual(["Title a", "Title b"]);
  const a = rowButton("Title a");
  const b = rowButton("Title b");
  expect(a.querySelector(".hub-session-meta")?.textContent).toBe("Owner of a · machine-a");
  expect(b.querySelector(".hub-session-meta")?.textContent).toBe("Owner of b · machine-b");
  expect(a.querySelector(".session-item-time")?.textContent).toBe("just now");
  expect(b.querySelector(".session-item-time")?.textContent).not.toBe("just now");
  expect(b.querySelector(".session-item-time")?.textContent?.length).toBeGreaterThan(0);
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
  await click(buttonByText(dialog()!, "Restore here"));
  expect(dialog()).toBeNull();
  expect(k.pulls()[2]!.params).toEqual({ cwd: "/work/here", hubSessionId: "a", confirmRepositoryMismatch: true });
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

test("a repository question that arrives while the group is off screen is asked when the group is drawn again", async () => {
  const k = await drawLoaded([row("a")]);
  await click(rowButton("Title a"));
  await unmount();
  await k.pulls()[0]!.answer({ confirm: { recorded: "git.example.test/team/repo", current: null } });
  expect(k.pulls()).toHaveLength(1);
  await draw(k);
  expect(dialog()?.textContent).toContain("git.example.test/team/repo");
  await click(buttonByText(dialog()!, "Restore here"));
  await k.pulls()[1]!.answer({ sessionId: "restored-after-yes" });
  expect(k.opened).toEqual(["restored-after-yes"]);
});

test("another project in the same window: a new request for it, and the answer for the project before is not drawn", async () => {
  const k = keryx("/work/one");
  await draw(k);
  // The window's one state, drawn for the project it changed to.
  const moved: Keryx = { ...k, access: { ...k.access, cwd: "/work/two" } };
  await draw(moved);
  expect(k.sent.map((s) => s.params)).toEqual([{ cwd: "/work/one" }, { cwd: "/work/two" }]);
  await k.sent[1]!.answer({ sessions: [row("two")] });
  await k.sent[0]!.answer({ sessions: [row("one"), row("one-more")] });
  expect(rowTitles()).toEqual(["Title two"]);
});

test("a restored row says it opens the restored copy; once the Hub copy is newer it says it restores, and choosing it pulls again", async () => {
  const k = await drawLoaded([row("a")]);
  expect(rowButton("Title a").getAttribute("title")).toMatch(/^Restore into this project\. Written on machine-a in \/work\/repo/);
  await click(rowButton("Title a"));
  await k.pulls()[0]!.answer({ sessionId: "first-copy" });
  expect(rowButton("Title a").getAttribute("title")).toMatch(/^Open the copy restored into this project\. Written on machine-a in \/work\/repo/);

  await click(host.querySelector('[aria-label="Refresh the sessions from the Hub"]') as HTMLElement);
  await k.lists()[1]!.answer({ sessions: [row("a", { syncedAt: "2026-03-10T12:00:30.000Z", lineCount: 7 })] });
  expect(rowButton("Title a").getAttribute("title")).toMatch(/^Restore into this project\./);
  await click(rowButton("Title a"));
  expect(k.pulls()).toHaveLength(2);
  await k.pulls()[1]!.answer({ sessionId: "second-copy" });
  expect(k.opened).toEqual(["first-copy", "second-copy"]);
  expect(rowButton("Title a").getAttribute("title")).toMatch(/^Open the copy restored into this project\./);
});

test("a pull keryx has not answered within the wait: the row says it is still restoring and sends nothing more, the other rows are free, and the late answer opens the session", async () => {
  const k = await drawLoaded([row("a"), row("b")]);
  await click(rowButton("Title a"));
  expect(k.waits).toHaveLength(1);
  await act(async () => k.waits[0]!());
  const note = host.querySelector(".hub-session-note");
  expect(note?.textContent).toBe("Still restoring: keryx has not answered yet.");
  expect(note?.getAttribute("role")).toBe("status");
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
  const buckets = Array.from(host.querySelectorAll(".session-list > li > .session-bucket")).map((e) => e.textContent);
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
