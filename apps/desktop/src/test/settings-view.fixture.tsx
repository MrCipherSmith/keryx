import assert from "node:assert/strict";
import { version as buildVersion } from "../../src-tauri/tauri.conf.json";
import { registerDom, unregisterDom } from "./dom";

// Production caches the first host connection. Keep the native mock in its own process.
registerDom();
const { desktopVersion, settingsGet } = await import("../platform/commands");
assert.equal(await desktopVersion(), buildVersion, "Browser builds use the release manifest version");
const { mockIPC, clearMocks } = await import("@tauri-apps/api/mocks");
// The Assistant tab's host commands (the bundled `keryx assistant` verbs), recorded so a scenario can show
// that the tab asks nothing of a project.
const assistantCalls: string[] = [];
const rightsView = {
  schemaVersion: 1, outcome: "ok", path: "/data/assistant/rights.json", source: "file", revision: 3, rightsVersion: 9,
  floorClasses: ["publish"], rights: { version: 1, revision: 3, default: "suggest-only", classes: {}, projects: {} },
};
const configView = {
  schemaVersion: 1, outcome: "ok", path: "/data/assistant/config.json", source: "file",
  config: { deadlineSeconds: 300, tiers: { triage: "light", judgement: "standard" }, breaker: { consecutive: 3, flood: 20 },
    telegram: { chatId: -100777, allowedUserIds: [11, 12], topicName: "Ops desk" } },
};
mockIPC((cmd, args) => {
  if (cmd === "plugin:app|version") return "4.3.2";
  if (cmd === "settings_get") return { keryxSource: "auto", customPath: null, recentProjects: [] };
  if (cmd === "assistant_status") {
    assistantCalls.push(cmd);
    return { running: false, pid: null, telegram: "not-configured", tokenSet: true, sourcesCovered: [], sessions: [], pending: [] };
  }
  const action = (args as { action?: { type?: string } } | undefined)?.action;
  if (cmd === "assistant_settings" && (action?.type === "rightsShow" || action?.type === "configShow")) {
    assistantCalls.push(`${cmd}:${action.type}`);
    return { ok: true, exitCode: 0, stdout: JSON.stringify(action.type === "rightsShow" ? rightsView : configView), stderr: "" };
  }
  throw new Error(`Unexpected host command: ${cmd}`);
});

const React = await import("react");
const { createRoot } = await import("react-dom/client");
const { SettingsView } = await import("../shell/SettingsView");
const { Dialog } = await import("../components/ui");
const prefs = await import("../lib/prefs");
const matchMedia = window.matchMedia;
const host = document.body.appendChild(document.createElement("div"));
const root = createRoot(host);
const { act } = React;

async function check(scenario: string, run: () => Promise<void>) {
  try {
    await act(() => root.render(null));
    window.matchMedia = matchMedia;
    prefs.setPrefs({ theme: "light", lightPalette: "default", darkPalette: "default" });
    await run();
  } catch (cause) {
    throw new Error(scenario, { cause });
  }
}

async function openSettings(onBack = () => {}) {
  await act(() => root.render(<SettingsView onBack={onBack} integrations={<p>GitHub connector</p>} />));
  // The Settings effect waits for the same lazy native backend connection.
  await act(async () => { await settingsGet(); });
}

function activePanel(): Element {
  const panel = host.querySelector('[role="tabpanel"]:not([hidden])');
  assert.ok(panel);
  return panel;
}

function tab(name: string): HTMLButtonElement {
  const button = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]')).find((el) => el.textContent === name);
  assert.ok(button);
  return button;
}

function radio(name: string) {
  return Array.from(activePanel().querySelectorAll<HTMLButtonElement>('[role="radio"]'))
    .find((el) => el.textContent === name);
}

function key(target: Element, name: string) {
  return act(() => void target.dispatchEvent(new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true })));
}

try {
  await check("About shows the running Desktop version separately from the CLI", async () => {
    await act(() => root.render(<SettingsView initialTab="desktop" agentVersion="8.7.6" />));
    await act(async () => { await settingsGet(); });
    const about = activePanel().querySelector('[aria-labelledby="s-about"]');
    assert.deepEqual(Array.from(about!.querySelectorAll("dt + dd"), el => el.textContent),
      ["4.3.2", "8.7.6", "Keryx.app"]);
  });

  // Review r1 F-037: the rail and the palette show the assistant by the Keryx mark; its Settings tab did too, not a sparkle.
  await check("The Assistant tab carries the Keryx mark like the rail and the palette", async () => {
    await openSettings();
    const assistant = tab("Assistant");
    assert.ok(assistant.querySelector("img.inline-mark"), "the Assistant tab shows the Keryx mark");
    assert.equal(assistant.querySelector("svg"), null, "no sparkle icon");
    assert.ok(tab("Appearance").querySelector("svg"), "the other tabs keep their icons");
  });

  await check("Tabs switch by keyboard and keep the Desktop draft", async () => {
    await openSettings();
    assert.deepEqual(Array.from(host.querySelectorAll('[role="tab"]')).map((el) => el.textContent),
      ["Appearance", "Projects", "Sessions", "Routing", "Integrations", "Assistant", "Desktop"]);
    await key(tab("Appearance"), "ArrowDown");
    assert.equal(tab("Projects").getAttribute("aria-selected"), "true");
    assert.equal(document.activeElement, tab("Projects"));
    await key(tab("Projects"), "ArrowDown");
    assert.equal(document.activeElement, tab("Sessions"));
    await act(() => tab("Desktop").click());
    const custom = Array.from(activePanel().querySelectorAll<HTMLLabelElement>("label"))
      .find((el) => el.textContent?.includes("Custom executable"));
    assert.ok(custom);
    await act(() => custom.querySelector("input")!.click());
    const executable = 'input[placeholder="/path/to/keryx or a wrapper script"]';
    assert.ok(activePanel().querySelector(executable));
    const saveCli = Array.from(activePanel().querySelectorAll("button")).find(button => button.textContent?.trim() === "Save");
    assert.equal(saveCli?.disabled, true, "A blank custom CLI cannot overwrite working settings");
    await act(() => tab("Integrations").click());
    assert.match(activePanel().textContent ?? "", /GitHub connector/);
    await act(() => tab("Desktop").click());
    assert.ok(activePanel().querySelector(executable));
  });

  await check("Routing switches /route and shows the model tiers only while it is off", async () => {
    const { RoutingSettings } = await import("../shell/RoutingSettings");
    const sent: string[] = [];
    let on = true;
    const rpc = async <T,>(_method: string, params?: unknown): Promise<T> => {
      const { name, args } = params as { name: string; args: string };
      sent.push(`/${name} ${args}`.trim());
      if (name === "route") {
        if (args) on = args === "on";
        return { text: `Route: ${on ? "on" : "off"}\n` } as T;
      }
      return { text: JSON.stringify({ revision: "r", saveBlocked: false, enabled: false, projectEnabled: null, notices: [],
        personalOverrides: false, projectOverrides: false, projectTrustRequired: false, tiers: [] }) } as T;
    };
    const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve)); });
    await act(() => root.render(<SettingsView initialTab="routing" routing={<RoutingSettings sessionId="s1" models={[]} rpc={rpc} />} />));
    await settle();
    assert.equal(radio("On")?.getAttribute("aria-checked"), "true");
    assert.equal(activePanel().querySelector('[aria-labelledby="s-tiers"]'), null);
    await act(() => radio("Off")!.click());
    await settle();
    assert.equal(radio("Off")?.getAttribute("aria-checked"), "true");
    assert.match(activePanel().querySelector('[aria-labelledby="s-tiers"]')?.textContent ?? "", /Strong.*Middle.*Light.*Save routing/);
    assert.deepEqual(sent, ["/route", "/routing tiers", "/route off"]);

    await act(() => root.render(<SettingsView initialTab="routing" />));
    assert.match(activePanel().textContent ?? "", /Open a project to set up model routing/);
  });

  await check("Routing reads and saves with no session, so a running turn cannot defer it", async () => {
    const { RoutingSettings } = await import("../shell/RoutingSettings");
    const tiers = (revision: string) => ({ revision, saveBlocked: false, enabled: false, projectEnabled: null, notices: [],
      personalOverrides: false, projectOverrides: false, projectTrustRequired: false, tiers: [] });
    const sent: [string, unknown][] = [];
    let route = true;
    let refuse = "";
    const rpc = async <T,>(method: string, params?: unknown): Promise<T> => {
      sent.push([method, params]);
      if (refuse) throw new Error(`_keryx/routing/set: ${refuse}`);
      const change = params as { route?: boolean; tiers?: unknown };
      if (change.route !== undefined) route = change.route;
      return { route, tiers: tiers(change.tiers ? "r2" : "r1") } as T;
    };
    const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve)); });
    const save = () => Array.from(activePanel().querySelectorAll("button")).find(button => button.textContent?.trim() === "Save routing");
    await act(() => root.render(<SettingsView initialTab="routing" routing={<RoutingSettings cwd="/work/project" models={[]} rpc={rpc} />} />));
    await settle();
    assert.equal(radio("On")?.getAttribute("aria-checked"), "true");
    await act(() => radio("Off")!.click());
    await settle();
    await act(() => save()!.click());
    await settle();
    assert.deepEqual(sent, [
      ["_keryx/routing/get", { cwd: "/work/project" }],
      ["_keryx/routing/set", { cwd: "/work/project", route: false }],
      ["_keryx/routing/set", { cwd: "/work/project", tiers: { revision: "r1", modelPools: { strong: [], middle: [], light: [] }, enabled: false, replaceOverrides: false } }],
    ]);
    // The next save is made at the revision the last one answered, with no reload in between.
    refuse = "routing settings revision conflict; read the settings again before writing";
    await act(() => save()!.click());
    await settle();
    assert.equal((sent.at(-1)![1] as { tiers: { revision: string } }).tiers.revision, "r2");
    assert.equal(activePanel().querySelector('[role="alert"]')?.textContent, "routing settings revision conflict; read the settings again before writingReload saved settings");
  });

  await check("The Assistant tab is in both windows' Settings and loads from the bundled keryx alone, with no project", async () => {
    const { AssistantSettings } = await import("../assistant/settings/AssistantSettings");
    const { RoutingSettings } = await import("../shell/RoutingSettings");
    const settle = async () => {
      for (let i = 0; i < 5; i += 1) await act(async () => { await new Promise(resolve => setTimeout(resolve)); });
    };
    const loaded = () => {
      const panel = activePanel().textContent ?? "";
      assert.match(panel, /Stopped/);
      assert.match(panel, /Telegram: the assistant's own bot/);
      assert.match(panel, /Bot token: set/);
      assert.match(panel, /Model and timing/);
      assert.match(panel, /Revision 3/);
      const value = (label: string) => Array.from(activePanel().querySelectorAll("label"))
        .find(el => el.querySelector(".field-label")?.textContent === label)?.querySelector<HTMLInputElement>("input, select")?.value;
      assert.deepEqual(["Chat id", "Allowed user ids", "Topic name", "Triage tier", "Judgement tier", "Deadline (seconds)"].map(value),
        ["-100777", "11, 12", "Ops desk", "light", "standard", "300"], "The fields show the saved settings");
      assert.deepEqual([...assistantCalls].sort(), ["assistant_settings:configShow", "assistant_settings:rightsShow", "assistant_status"]);
    };

    // The welcome screen's shape: no project, no keryx session, no routing form.
    assistantCalls.length = 0;
    await act(() => root.render(<SettingsView onBack={() => {}} projects={<p>Projects</p>} integrations={<p>GitHub connector</p>}
      assistant={<AssistantSettings />} />));
    assert.deepEqual(assistantCalls, [], "The tab loads only when it is opened");
    await act(() => tab("Assistant").click());
    await settle();
    loaded();

    // The project window's shape: the same tab, and nothing is asked of the project's keryx.
    await act(() => root.render(null));
    assistantCalls.length = 0;
    const projectRpc: string[] = [];
    const rpc = async <T,>(method: string): Promise<T> => {
      projectRpc.push(method);
      throw new Error(`${method}: no project rpc in this scenario`);
    };
    await act(() => root.render(<SettingsView agentVersion="8.7.6" onBack={() => {}} initialTab="assistant"
      routing={<RoutingSettings cwd="/work/project" models={[]} rpc={rpc} />} projects={<p>Projects</p>}
      integrations={<p>GitHub connector</p>} assistant={<AssistantSettings />} />));
    await settle();
    loaded();
    assert.deepEqual(projectRpc, []);
  });

  await check("Close and Escape leave Settings, with initial focus on Close", async () => {
    let closed = 0;
    await openSettings(() => closed++);
    const close = host.querySelector<HTMLButtonElement>('button[aria-label="Close Settings"]');
    assert.ok(close);
    assert.equal(document.activeElement, close);
    await key(close, "Escape");
    await act(() => close.click());
    assert.equal(closed, 2);
  });

  await check("Escape leaves Settings open while editing a field or dismissing a nested dialog", async () => {
    let closed = 0;
    function Integrations() {
      const [dialog, setDialog] = React.useState(false);
      return <>
        <input aria-label="Account name" />
        <button onClick={() => setDialog(true)}>Open dialog</button>
        {dialog ? <Dialog title="Account sign-in" onClose={() => setDialog(false)}><button>Continue</button></Dialog> : null}
      </>;
    }
    await act(() => root.render(<SettingsView initialTab="integrations" onBack={() => closed++} integrations={<Integrations />} />));
    const input = activePanel().querySelector("input")!;
    await key(input, "Escape");
    await act(() => activePanel().querySelector("button")!.click());
    const dialog = activePanel().querySelector('[role="dialog"]');
    assert.ok(dialog);
    await key(dialog.querySelector("button")!, "Escape");
    assert.equal(activePanel().querySelector('[role="dialog"]'), null);
    assert.equal(closed, 0);
  });

  const light = prefs.PALETTES.find((p) => p.group === "light")!;
  const dark = prefs.PALETTES.find((p) => p.group === "dark")!;
  await check("Palette choices follow display mode without overwriting the other mode", async () => {
    await openSettings();
    assert.equal(radio(dark.label), undefined);
    await act(() => radio(light.label)!.click());
    assert.equal(document.documentElement.dataset.palette, light.id);
    assert.equal(document.documentElement.dataset.theme, "light");
    await act(() => radio("Dark")!.click());
    assert.equal(radio(light.label), undefined);
    await act(() => radio(dark.label)!.click());
    assert.equal(document.documentElement.dataset.palette, dark.id);
    await act(() => radio("Light")!.click());
    assert.equal(radio(light.label)?.getAttribute("aria-checked"), "true");
    assert.equal(document.documentElement.dataset.palette, light.id);
  });

  await check("A peer project changes appearance while this project's panel stays open", async () => {
    prefs.setPrefs({ sidePanel: "code", sidePanelSub: { code: "files" } });
    const stop = prefs.watchAppearance();
    const key = "keryx.prefs.v1";
    try {
      await openSettings();
      const peer = JSON.stringify({ ...prefs.getPrefs(), theme: "dark", darkPalette: dark.id, textSize: "large", sidePanel: "terminal" });
      localStorage.setItem(key, peer);
      await act(() => window.dispatchEvent(new StorageEvent("storage", { key, newValue: peer })));
      assert.equal(document.documentElement.dataset.theme, "dark");
      assert.equal(document.documentElement.dataset.palette, dark.id);
      assert.equal(prefs.getPrefs().textSize, "large");
      assert.equal(prefs.getPrefs().sidePanel, "code");
      assert.equal(radio("Dark")?.getAttribute("aria-checked"), "true");
      assert.equal(localStorage.getItem(key), peer, "Receiving another view's preference does not write it back");

      localStorage.setItem(key, JSON.stringify({ ...prefs.getPrefs(), theme: "light", font: "serif" }));
      await act(() => prefs.setPrefs({ sidePanel: "session", sidePanelSub: { session: "agents" } }));
      assert.equal(prefs.getPrefs().font, "serif", "A panel interaction preserves a newer theme before notification");
      assert.equal(document.documentElement.dataset.theme, "light");
    } finally {
      stop();
    }
  });

  await check("System updates visible and applied palettes when the OS appearance changes", async () => {
    const media = Object.assign(new EventTarget(), { matches: false });
    window.matchMedia = () => media as unknown as MediaQueryList;
    prefs.setPrefs({ theme: "system", lightPalette: light.id, darkPalette: dark.id });
    const stop = prefs.watchAppearance();
    try {
      await openSettings();
      assert.equal(radio(light.label)?.getAttribute("aria-checked"), "true");
      await act(() => {
        media.matches = true;
        media.dispatchEvent(new Event("change"));
      });
      assert.equal(document.documentElement.dataset.theme, "dark");
      assert.equal(document.documentElement.dataset.palette, dark.id);
      assert.equal(radio(dark.label)?.getAttribute("aria-checked"), "true");
    } finally {
      stop();
    }
  });
} finally {
  await act(() => root.unmount());
  clearMocks();
  await unregisterDom();
}
