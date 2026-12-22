// The project catalog read once for the app (review 2026-12-16 architecture-w3 F-001, UX-101): a failed read is not an
// empty list, and the assistant settings do not read the catalog again when the app hands its list down.
import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";
import type { AssistantRightsView } from "../platform/assistant";
import type { AssistantSettingsApi, AssistantSettingsStatus } from "../assistant/settings/api";

let root: Root;
let host: HTMLElement;
let React: typeof import("react");
let real: typeof import("../platform/commands");
let useProjectCatalog: typeof import("./projectCatalog").useProjectCatalog;
let desktopProjectsOf: typeof import("./projectCatalog").desktopProjectsOf;
let desktopProjectEntries: typeof import("./projectCatalog").desktopProjectEntries;
let readDesktopProjects: typeof import("./projectCatalog").readDesktopProjects;
let AssistantSettings: typeof import("../assistant/settings/AssistantSettings").AssistantSettings;

/** What the mocked `settingsGet` does next, and how often it was called. */
const catalogRead = { calls: 0, fail: false };

beforeAll(async () => {
  registerDom();
  real = { ...(await import("../platform/commands")) };
  mock.module("../platform/commands", () => ({
    ...real,
    settingsGet: async () => {
      catalogRead.calls += 1;
      if (catalogRead.fail) throw new Error("settings_get refused");
      return { recentProjects: ["/work/a"], removedProjects: [] };
    },
  }));
  React = await import("react");
  ({ useProjectCatalog, desktopProjectsOf, desktopProjectEntries, readDesktopProjects } = await import("./projectCatalog"));
  AssistantSettings = (await import("../assistant/settings/AssistantSettings")).AssistantSettings;
  host = document.createElement("div");
  document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});

afterAll(async () => {
  mock.module("../platform/commands", () => real);
  await React.act(() => root.unmount());
  await unregisterDom();
});

beforeEach(async () => {
  catalogRead.calls = 0;
  catalogRead.fail = false;
  await React.act(() => root.render(null));
});

async function settle() {
  for (let i = 0; i < 10; i += 1) await React.act(async () => { await Promise.resolve(); });
}

const ready = { recent: ["/work/a", "relative"], removed: ["/work/gone"], ready: true, failed: false };

test("a catalog that was read lists the absolute, not removed projects, and a failed read lists none", () => {
  expect(desktopProjectsOf({ ...ready, recent: ["/work/a", "/work/gone", "relative"] }, [{ path: "/work/b", name: "b", references: [] }])).toEqual(["/work/a", "/work/b"]);
  expect(desktopProjectsOf({ recent: [], removed: [], ready: false, failed: false }, [])).toBe("loading");
  // Ready and failed: the empty lists are not a list that was read, so no project may be called unknown.
  expect(desktopProjectsOf({ recent: [], removed: [], ready: true, failed: true }, [{ path: "/work/b", name: "b", references: [] }])).toBe("failed");
});

// What the assistant chat tells keryx (`_keryx/assistant/desktop_projects`): local projects once each, named by their
// saved configuration; a remote one is left out (its keryx runs on the remote host).
test("Desktop's projects for the assistant: local ones once each, with a saved configuration's name", () => {
  const configs = [
    { path: "/work/b", name: " Bee ", references: [] },
    { path: "/work/a", name: "Alpha", references: [] },
    { path: "/srv/remote", name: "Remote", references: [], host: "box" },
  ];
  expect(desktopProjectEntries(ready, configs)).toEqual([{ path: "/work/a", name: "Alpha" }, { path: "/work/b", name: "Bee" }]);
  expect(desktopProjectEntries({ ...ready, ready: false }, configs)).toEqual([]);
  expect(desktopProjectEntries({ ...ready, failed: true }, configs)).toEqual([]);
});

test("Desktop's projects are read afresh; a settings read that fails gives no list rather than an empty one", async () => {
  localStorage.setItem("keryx.desktop.projectConfigs", JSON.stringify([{ path: "/work/c", name: "Cee", references: [] }]));
  try {
    expect(await readDesktopProjects()).toEqual([{ path: "/work/a" }, { path: "/work/c", name: "Cee" }]);
    catalogRead.fail = true;
    expect(await readDesktopProjects()).toBeNull();
  } finally {
    localStorage.removeItem("keryx.desktop.projectConfigs");
  }
});

test("the catalog hook marks a failed read as failed, and a later read that works clears it", async () => {
  catalogRead.fail = true;
  let seen: ReturnType<typeof useProjectCatalog> | undefined;
  function Probe() { seen = useProjectCatalog(); return null; }
  await React.act(async () => { root.render(<Probe />); });
  await settle();
  expect(seen).toMatchObject({ ready: true, failed: true, recent: [], removed: [] });
  expect(desktopProjectsOf(seen!, [])).toBe("failed");

  catalogRead.fail = false;
  await React.act(async () => { root.render(null); });
  await React.act(async () => { root.render(<Probe />); });
  await settle();
  expect(seen).toMatchObject({ ready: true, failed: false, recent: ["/work/a"] });
});

function rightsWithProject(project: string): AssistantRightsView {
  return {
    schemaVersion: 1, outcome: "ok", path: "/data/assistant/rights.json", source: "file", revision: 2, rightsVersion: 7,
    floorClasses: ["publish"],
    rights: { default: "suggest-only", classes: {}, projects: { [project]: { "project-write": "never" } } } as Extract<AssistantRightsView, { outcome: "ok" }>["rights"],
  };
}

function fakeApi(project: string): AssistantSettingsApi {
  const status = { running: false, pid: null, telegram: "not-configured", tokenSet: false, sourcesCovered: [], sessions: [], projects: [project], pending: [] } as unknown as AssistantSettingsStatus;
  return {
    status: async () => status,
    configShow: async () => ({ schemaVersion: 1, outcome: "ok", path: "/c", source: "defaults", config: { deadlineSeconds: 120, tiers: { triage: "light", judgement: "standard" }, breaker: { consecutive: 3, flood: 20 }, telegram: { chatId: null, allowedUserIds: [], topicName: null }, chat: { provider: null, model: null } } }),
    rightsShow: async () => structuredClone(rightsWithProject(project)),
    // AssistantSettings renders the launch toggle, which reads this setting on mount.
    autostart: async () => false,
    setAutostart: async (on: boolean) => on,
    loginStatus: async () => ({ backend: "launchd" as const, file: "", installed: false, loaded: false, programFound: false }),
    setLogin: async () => ({ backend: "launchd" as const, file: "", installed: true, loaded: true, programFound: true }),
  } as unknown as AssistantSettingsApi;
}

test("the rights editor does not read the catalog again when the app hands its list down", async () => {
  await React.act(async () => { root.render(<AssistantSettings api={fakeApi("/work/a")} desktopProjects={["/work/a"]} />); });
  await settle();
  expect(host.textContent).toContain("/work/a");
  expect(catalogRead.calls).toBe(0);
});

test("with no list handed down, the rights editor reads the catalog itself", async () => {
  await React.act(async () => { root.render(<AssistantSettings api={fakeApi("/work/a")} />); });
  await settle();
  expect(catalogRead.calls).toBe(1);
  expect(host.textContent).not.toContain("(unknown project)");
});

test("a failed Desktop catalog reaches the rights editor as failed: no project is called unknown", async () => {
  // keryx does not know the project either (status lists none), so only the Desktop list could call it unknown.
  const api = fakeApi("/work/a");
  api.status = async () => ({ running: false, pid: null, telegram: "not-configured", tokenSet: false, sourcesCovered: [], sessions: [], projects: ["/work/a"], pending: [] }) as unknown as AssistantSettingsStatus;
  await React.act(async () => { root.render(<AssistantSettings api={api} desktopProjects={desktopProjectsOf({ recent: [], removed: [], ready: true, failed: true }, [])} />); });
  await settle();
  expect(host.textContent).not.toContain("(unknown project)");
  expect(host.textContent).toContain("/work/a");
});
