import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import type { SessionInfo } from "../acp/types";
import { registerDom, unregisterDom } from "../test/dom";
import { HUB_SESSION_PULL, HUB_SESSIONS, type HubSessionRow } from "./hubSessions";
import type { HubSessionsAccess } from "./HubSessionsGroup";

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let HubSessionsGroup: typeof import("./HubSessionsGroup").HubSessionsGroup;
let SessionSidebar: typeof import("./SessionSidebar").SessionSidebar;
let createElement: typeof import("react").createElement;

beforeAll(async () => {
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
});

beforeEach(async () => {
  // Each test starts from an unmounted group: nothing of the one before is on screen or in flight.
  await act(() => root.render(createElement("div")));
});

const now = new Date().toISOString();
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
  pulls(): Sent[];
}

/** One keryx connection for a project: its requests are answered by the test, inside `act`. */
function keryx(cwd = "/work/here", extensions: readonly string[] = [HUB_SESSIONS, HUB_SESSION_PULL]): Keryx {
  const sent: Sent[] = [];
  const opened: string[] = [];
  return {
    sent,
    opened,
    pulls: () => sent.filter((s) => s.method === HUB_SESSION_PULL),
    access: {
      extensions,
      cwd,
      request: <T,>(method: string, params?: unknown) =>
        new Promise<T>((resolve) => {
          sent.push({ method, params: params as Record<string, unknown>, answer: (value) => act(async () => resolve(value as T)) });
        }),
      open: async (sessionId) => { opened.push(sessionId); },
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

test("another project: a new request for it, and the answer for the project before is not drawn", async () => {
  const first = keryx("/work/one");
  await draw(first);
  const second = keryx("/work/two");
  await draw(second);
  expect(second.sent.map((s) => s.params)).toEqual([{ cwd: "/work/two" }]);
  await second.sent[0]!.answer({ sessions: [row("two")] });
  await first.sent[0]!.answer({ sessions: [row("one"), row("one-more")] });
  expect(rowTitles()).toEqual(["Title two"]);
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

  await click(Array.from(host.querySelectorAll<HTMLElement>('[role="radio"]')).find((b) => b.textContent?.startsWith("Archived")) as HTMLElement);
  expect(group()).toBeNull();
});
