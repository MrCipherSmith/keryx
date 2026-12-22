import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../../test/dom";
import type { AssistantCliOutput, AssistantConfigView, AssistantRightsView } from "../../platform/assistant";
import type { ReviewLaunchModel } from "../../review/ReviewLaunchDialog";
import type { AssistantConfigValues, AssistantSettingsApi, AssistantSettingsStatus } from "./api";

let root: Root;
let host: HTMLElement;
let React: typeof import("react");
let AssistantSettings: typeof import("./AssistantSettings").AssistantSettings;
let AssistantCliError: typeof import("../../platform/assistant").AssistantCliError;

beforeAll(async () => {
  registerDom();
  React = await import("react");
  AssistantSettings = (await import("./AssistantSettings")).AssistantSettings;
  AssistantCliError = (await import("../../platform/assistant")).AssistantCliError;
  host = document.createElement("div");
  document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});

afterAll(async () => {
  await React.act(() => root.unmount());
  await unregisterDom();
});

beforeEach(async () => {
  await React.act(() => root.render(null));
});

// ---- a fake of the platform verbs: the CLI's state, a call log and queued refusals ----

type Verb = keyof AssistantSettingsApi;
const FLOOR = ["agent-launch-unbounded", "publish", "destructive", "escalated-by-permission-layer", "self-request", "unknown"];

function rightsOk(revision: number | null, rights: Record<string, unknown>, floorClasses = FLOOR): AssistantRightsView {
  return {
    schemaVersion: 1, outcome: "ok", path: "/data/assistant/rights.json", source: revision === null ? "defaults" : "file",
    revision, rightsVersion: 7, floorClasses,
    rights: { default: "suggest-only", classes: {}, projects: {}, ...rights } as Extract<AssistantRightsView, { outcome: "ok" }>["rights"],
  };
}

function defaultConfig(): AssistantConfigValues {
  return {
    deadlineSeconds: 120,
    relayDesktopSessions: true,
    switches: { addressBook: true, service: false, capabilities: false },
    switchesFromEnv: {},
    tiers: { triage: "light", judgement: "standard" },
    breaker: { consecutive: 3, flood: 20 },
    telegram: { chatId: null, allowedUserIds: [], topicName: null },
    chat: { provider: null, model: null },
  };
}

function fakeCli(initial: { status?: Partial<AssistantSettingsStatus>; rights?: AssistantRightsView; config?: AssistantConfigValues; configView?: AssistantConfigView } = {}) {
  const state = {
    status: { running: false, pid: null, telegram: "not-configured", tokenSet: false, sourcesCovered: [], sessions: [], projects: [], pending: [], ...initial.status } as AssistantSettingsStatus,
    rights: initial.rights ?? rightsOk(4, { classes: { "project-write": "never" } }),
    config: initial.config ?? defaultConfig(),
  };
  const calls: Array<[Verb, ...unknown[]]> = [];
  const refusals: Partial<Record<Verb, Array<{ error: Error; when?: unknown }>>> = {};
  const gates: Partial<Record<Verb, Promise<void>>> = {};
  const ok: AssistantCliOutput = { ok: true, exitCode: 0, stdout: "", stderr: "" };
  /** The chat pair as stored after every write that touched it: what a New chat starting right then would read. */
  const storedPairs: string[] = [];
  const pairText = (pair: { provider: string | null; model: string | null }) => `${pair.provider || "not chosen"}/${pair.model || "not chosen"}`;
  const chatOf = () => ({ provider: state.config.chat?.provider ?? null, model: state.config.chat?.model ?? null });
  const revisionNow = () => (state.rights.outcome === "ok" ? state.rights.revision ?? 0 : 0);
  /** The CLI's own refusal of a write whose expected state moved (src/commands/assistant.ts). */
  const stale = (message: string) => new AssistantCliError(message, 1);
  async function verb<T>(name: Verb, args: unknown[], effect: () => T): Promise<T> {
    calls.push([name, ...args]);
    await gates[name];
    const queue = refusals[name] ?? [];
    const index = queue.findIndex((r) => r.when === undefined || r.when === args[0]);
    if (index >= 0) throw queue.splice(index, 1)[0]!.error;
    return effect();
  }
  const api: AssistantSettingsApi = {
    status: () => verb("status", [], () => structuredClone(state.status)),
    start: () => verb("start", [], () => { state.status = { ...state.status, running: true, pid: 77 }; return ok; }),
    stop: () => verb("stop", [], () => { state.status = { ...state.status, running: false, pid: null }; return ok; }),
    // Desktop's own launch switch (AutostartSection.dom.test.tsx tests it): not a keryx verb, so not in the call log.
    autostart: async () => false,
    setAutostart: async (on) => on,
  loginStatus: async () => ({ backend: "launchd", file: "/home/LaunchAgents/com.keryx.assistant.plist", installed: false, loaded: false, programFound: false }),
  setLogin: async () => ({ ok: true, exitCode: 0, stdout: "", stderr: "" }),
    configShow: () => verb("configShow", [], () => initial.configView ?? {
      schemaVersion: 1 as const, outcome: "ok" as const, path: "/data/assistant/config.json", source: "file" as const, config: structuredClone(state.config),
    }),
    // `config set --expected`, `telegram set-chat|set-users|set-topic --expected-*` (review r1 F-011): keryx compares the
    // values the caller read with the stored ones inside its write lock and refuses a moved one as stale.
    configSet: (key, value, expected) => verb("configSet", [key, value, expected], () => {
      if (key === "relayDesktopSessions") {
        const stored = String(state.config.relayDesktopSessions);
        if (expected !== stored) throw stale(`Not saved (stale): ${key} is now ${stored}, not ${expected} as expected: it changed since it was read. config.json is unchanged.`);
        state.config.relayDesktopSessions = value === "true";
        return ok;
      }
      if (key.startsWith("switches.")) {
        const switches = state.config.switches!;
        const name = key.slice("switches.".length) as keyof typeof switches;
        if (expected !== String(switches[name])) throw stale(`Not saved (stale): ${key} is now ${switches[name]}, not ${expected} as expected.`);
        switches[name] = value === "true";
        return ok;
      }
      const now = key === "deadlineSeconds" ? String(state.config.deadlineSeconds) : state.config.tiers[key === "tiers.triage" ? "triage" : "judgement"];
      if (expected !== undefined && now !== expected) {
        throw stale(`Not saved (stale): ${key} is now ${now}, not ${expected} as expected: it changed since it was read. config.json is unchanged.`);
      }
      // The chat's pair is never written key by key any more (review r2 F-018): only setChatModel writes it.
      if (key === "deadlineSeconds") state.config.deadlineSeconds = Number(value);
      else state.config.tiers[key === "tiers.triage" ? "triage" : "judgement"] = value;
      return ok;
    }),
    setToken: (token) => verb("setToken", [token], () => { state.status = { ...state.status, tokenSet: true }; return ok; }),
    setChat: (chatId, userIds, expected) => verb("setChat", [chatId, userIds, expected], () => {
      const { telegram } = state.config;
      if (expected !== undefined && (telegram.chatId !== expected.chatId || telegram.allowedUserIds.join(",") !== expected.userIds.join(","))) {
        throw stale(`Not saved (stale): telegram.chatId is now ${telegram.chatId ?? "not set"}, telegram.allowedUserIds is now ${telegram.allowedUserIds.join(",") || "not set"}: it changed since it was read. config.json is unchanged.`);
      }
      state.config.telegram = { ...state.config.telegram, chatId, allowedUserIds: userIds };
      state.status = { ...state.status, telegram: state.status.tokenSet ? "configured" : "not-configured" };
      return ok;
    }),
    setUsers: (userIds, expected) => verb("setUsers", [userIds, expected], () => {
      if (expected !== undefined && state.config.telegram.allowedUserIds.join(",") !== expected.join(",")) {
        throw stale(`Not saved (stale): telegram.allowedUserIds is now ${state.config.telegram.allowedUserIds.join(",") || "not set"}: it changed since it was read. config.json is unchanged.`);
      }
      state.config.telegram = { ...state.config.telegram, allowedUserIds: userIds };
      return ok;
    }),
    setTopic: (name, expected) => verb("setTopic", [name, expected], () => {
      if (expected !== undefined && (state.config.telegram.topicName ?? "") !== expected) {
        throw stale(`Not saved (stale): telegram.topicName is now ${state.config.telegram.topicName ?? "not set"}, not ${expected || "not set"} as expected: it changed since it was read. config.json is unchanged.`);
      }
      state.config.telegram = { ...state.config.telegram, topicName: name };
      return ok;
    }),
    // `config set-chat-model`: both keys in one locked edit; with the expected pair, a moved pair is refused as stale.
    setChatModel: (pair, expected) => verb("setChatModel", [pair, expected], () => {
      const now = chatOf();
      if (expected && ((now.provider ?? "") !== expected.provider || (now.model ?? "") !== expected.model)) {
        throw stale(`Not saved (stale): the chat model is now ${pairText(now)}, not ${pairText(expected)} as expected: it changed since it was read. config.json is unchanged.`);
      }
      state.config.chat = { provider: pair.provider || null, model: pair.model || null };
      storedPairs.push(pairText(chatOf()));
      return ok;
    }),
    rightsShow: () => verb("rightsShow", [], () => structuredClone(state.rights)),
    // `rights set --expected-revision`: the check runs where the write does, so a save racing another editor is refused.
    rightsSet: (text, expectedRevision) => verb("rightsSet", [text, expectedRevision], () => {
      const current = state.rights;
      if (expectedRevision !== undefined && expectedRevision !== revisionNow()) {
        throw stale(`Rights not saved (stale): /data/assistant/rights.json is at revision ${revisionNow()}, not revision ${expectedRevision} as expected: it changed since it was read. Nothing was written.`);
      }
      const revision = (current.outcome === "ok" ? current.revision ?? 0 : 0) + 1;
      state.rights = rightsOk(revision, { ...(JSON.parse(text) as Record<string, unknown>), revision }, current.outcome === "ok" ? current.floorClasses : FLOOR);
      return ok;
    }),
  };
  /** The next call of `name` (whose first argument is `when`, if given) fails as the CLI would. */
  const refuse = (name: Verb, message: string, when?: unknown, exitCode: number | null = 1) => {
    (refusals[name] ??= []).push({ error: new AssistantCliError(message, exitCode), when });
  };
  const hold = (name: Verb) => {
    let release!: () => void;
    gates[name] = new Promise<void>((resolve) => { release = resolve; });
    return () => { delete gates[name]; release(); };
  };
  const count = (name: Verb) => calls.filter(([called]) => called === name).length;
  return { api, state, calls, refuse, hold, count, storedPairs };
}

// ---- DOM helpers ----

const text = () => host.textContent ?? "";
const button = (label: string) => {
  const found = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.trim() === label);
  if (!found) throw new Error(`no button "${label}"`);
  return found;
};
function field(label: string): HTMLInputElement | HTMLSelectElement {
  const byAria = host.querySelector<HTMLInputElement | HTMLSelectElement>(`[aria-label="${label}"]`);
  if (byAria) return byAria;
  const forLabel = Array.from(host.querySelectorAll("label[for]")).find((l) => l.textContent === label);
  const byFor = forLabel ? host.querySelector<HTMLInputElement | HTMLSelectElement>(`[id="${forLabel.getAttribute("for")}"]`) : null;
  if (byFor) return byFor;
  const wrapper = Array.from(host.querySelectorAll("label")).find((l) => l.querySelector(".field-label")?.textContent === label);
  const control = wrapper?.querySelector<HTMLInputElement | HTMLSelectElement>("input, select");
  if (!control) throw new Error(`no field "${label}"`);
  return control;
}
/** The inline error a field points at through aria-describedby, or "". */
function errorOf(label: string): string {
  const control = field(label);
  const ids = control.getAttribute("aria-describedby")?.split(" ") ?? [];
  return ids.map((id) => document.getElementById(id)).filter((el) => el?.getAttribute("role") === "alert").map((el) => el!.textContent).join(" ");
}
/** The hint a field points at through aria-describedby (the saved value beside an edit), or "". */
function hintOf(label: string): string {
  const ids = field(label).getAttribute("aria-describedby")?.split(" ") ?? [];
  return ids.map((id) => document.getElementById(id)).filter((el) => el?.classList.contains("field-hint")).map((el) => el!.textContent).join(" ");
}
async function setValue(label: string, value: string) {
  const control = field(label);
  const proto = control instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(control, value);
    control.dispatchEvent(new Event(control instanceof HTMLSelectElement ? "change" : "input", { bubbles: true }));
  });
}
/** The section-wide alert of the section headed `heading` (a conflict, a failed re-read), or "". */
function sectionError(heading: string): string {
  const section = Array.from(host.querySelectorAll("section")).find((s) => s.querySelector("h2")?.textContent === heading);
  if (!section) throw new Error(`no section "${heading}"`);
  return section.querySelector('[data-section-error][role="alert"]')?.textContent ?? "";
}
/** Lets every settled fake call reach the screen (the fake resolves within microtasks; no timer is involved). */
async function settle() {
  for (let i = 0; i < 10; i += 1) await React.act(async () => { await Promise.resolve(); });
}
async function click(label: string) {
  await React.act(async () => { button(label).click(); });
  await settle();
}
async function mount(cli: ReturnType<typeof fakeCli>, models: ReviewLaunchModel[] = []) {
  await React.act(async () => { root.render(<AssistantSettings api={cli.api} models={models} />); });
  await settle();
}

// ---- AC10: what the tab shows ----

test("shows a loading state, then the process, Telegram, model and timing, and the rights with their revision", async () => {
  const cli = fakeCli({
    status: { running: true, pid: 4242, telegram: { lastError: { kind: "proxy-blocked", host: "api.telegram.org" } }, tokenSet: true },
    config: { ...defaultConfig(), deadlineSeconds: 300, tiers: { triage: "standard", judgement: "standard" }, telegram: { chatId: -100777, allowedUserIds: [11, 12], topicName: "Ops desk" } },
  });
  const release = cli.hold("status");
  await React.act(async () => { root.render(<AssistantSettings api={cli.api} />); });
  expect(host.querySelector('[aria-busy="true"]')).not.toBeNull();
  release();
  await settle();

  expect(host.querySelector('[aria-busy="true"]')).toBeNull();
  expect(text()).toContain("Running (pid 4242)");
  expect(button("Stop").disabled).toBe(false);
  expect(text()).toContain("the assistant's own bot");
  expect(text()).toContain("proxy-blocked");
  expect(text()).toContain("Bot token: set");
  expect((field("Bot token") as HTMLInputElement).type).toBe("password");
  expect(field("Bot token").value).toBe("");
  // Every setting shows what is saved in config.json.
  expect(field("Chat id").value).toBe("-100777");
  expect(field("Allowed user ids").value).toBe("11, 12");
  expect(field("Topic name").value).toBe("Ops desk");
  expect(field("Triage tier").value).toBe("standard");
  expect(field("Judgement tier").value).toBe("standard");
  expect(field("Deadline (seconds)").value).toBe("300");
  expect(button("Save model and timing").disabled).toBe(true);
  expect(button("Save Telegram").disabled).toBe(true);
  expect(text()).toContain("Revision 4");
  expect(field("project-write right").value).toBe("never");
  const floorOptions = Array.from((field("publish right") as HTMLSelectElement).options).map((o) => o.value);
  expect(floorOptions).not.toContain("answer");
  expect(cli.calls.map(([verb]) => verb).sort()).toEqual(["configShow", "rightsShow", "status"]);
});

test("the token reads set from status before the chat is configured, and an older keryx falls back to the Telegram state", async () => {
  const cli = fakeCli({ status: { tokenSet: true } });
  await mount(cli);
  expect(text()).toContain("Not configured");
  expect(text()).toContain("Bot token: set");
  await React.act(() => root.render(null));
  const old = fakeCli({ status: { tokenSet: undefined, telegram: "configured" } });
  await mount(old);
  expect(text()).toContain("Bot token: set");
});

test("a config.json the loader refuses is named, and the settings fields stay blank", async () => {
  const cli = fakeCli({ configView: { schemaVersion: 1, outcome: "invalid", path: "/data/assistant/config.json", detail: 'config.json: unknown key "model"' } });
  await mount(cli);
  expect(text()).toContain('unknown key "model"');
  expect(field("Deadline (seconds)").value).toBe("");
  expect(field("Chat id").value).toBe("");
});

test("a stopped assistant with no Telegram set up offers Start and says the token is not set", async () => {
  const cli = fakeCli();
  await mount(cli);
  expect(text()).toContain("Stopped");
  expect(text()).toContain("Not configured");
  expect(text()).toContain("Bot token: not set");
  await click("Start");
  expect(cli.count("start")).toBe(1);
  expect(text()).toContain("Running (pid 77)");
});

test("a rights file the loader refuses is named, and the editor starts from the defaults", async () => {
  const cli = fakeCli({ rights: { schemaVersion: 1, outcome: "writable", path: "/data/assistant/rights.json", detail: "rights.json has a write bit set" } });
  await mount(cli);
  expect(text()).toContain("rights.json has a write bit set");
  expect(field("Default right").value).toBe("suggest-only");
});

// ---- AC11: refused saves keep what was saved and a corrected retry saves once ----

test("an invalid config value is refused inline, naming the setting, and the saved value stays on screen", async () => {
  const cli = fakeCli();
  await mount(cli);
  expect(field("Deadline (seconds)").value).toBe("120");
  await setValue("Deadline (seconds)", "300");
  await click("Save model and timing");
  // Loaded, then read back after the write. No re-read before it: keryx checks the value this tab read where it
  // writes (review r1 F-011).
  expect(cli.count("configShow")).toBe(2);
  expect(field("Deadline (seconds)").value).toBe("300");
  expect(text()).not.toContain("Saved:");

  cli.refuse("configSet", "Not saved: deadlineSeconds must be a whole number from 1 to 3600. config.json is unchanged.");
  await setValue("Deadline (seconds)", "-3");
  await click("Save model and timing");
  expect(errorOf("Deadline (seconds)")).toContain("deadlineSeconds");
  expect(field("Deadline (seconds)").getAttribute("aria-invalid")).toBe("true");
  expect(text()).toContain("Saved: 300");

  await setValue("Deadline (seconds)", "600");
  await click("Save model and timing");
  // Each write carries the value this tab last read for its key.
  expect(cli.calls.filter(([verb]) => verb === "configSet")).toEqual([
    ["configSet", "deadlineSeconds", "300", "120"],
    ["configSet", "deadlineSeconds", "-3", "300"],
    ["configSet", "deadlineSeconds", "600", "300"],
  ]);
  expect(errorOf("Deadline (seconds)")).toBe("");
  expect(field("Deadline (seconds)").value).toBe("600");
  expect(cli.state.config.deadlineSeconds).toBe(600);
  expect(text()).not.toContain("Saved:");
});

test("a partly refused save sends only what is still unsaved on retry", async () => {
  const cli = fakeCli();
  await mount(cli);
  await setValue("Triage tier", "standard");
  await setValue("Deadline (seconds)", "0");
  cli.refuse("configSet", "Not saved: deadlineSeconds must be a whole number from 1 to 3600. config.json is unchanged.", "deadlineSeconds");
  await click("Save model and timing");
  expect(field("Triage tier").value).toBe("standard");
  expect(errorOf("Deadline (seconds)")).toContain("deadlineSeconds");
  expect(errorOf("Triage tier")).toBe("");
  // The refused edit stays, with the saved value beside it.
  expect(field("Deadline (seconds)").value).toBe("0");
  expect(text()).toContain("Saved: 120");

  await setValue("Deadline (seconds)", "90");
  await click("Save model and timing");
  expect(cli.calls.filter(([verb]) => verb === "configSet")).toEqual([
    ["configSet", "tiers.triage", "standard", "light"],
    ["configSet", "deadlineSeconds", "0", "120"],
    ["configSet", "deadlineSeconds", "90", "120"],
  ]);
});

test("the save button is disabled while a save runs", async () => {
  const cli = fakeCli();
  await mount(cli);
  await setValue("Judgement tier", "light");
  const release = cli.hold("configSet");
  await React.act(async () => { button("Save model and timing").click(); });
  expect(button("Saving…").disabled).toBe(true);
  release();
  await settle();
  expect(button("Save model and timing").disabled).toBe(true);
  expect(field("Judgement tier").value).toBe("light");
  expect(cli.state.config.tiers.judgement).toBe("light");
});

test("a floor class set to answer is refused, naming the class; the revision stays and a corrected retry saves once", async () => {
  // This keryx's floor is wider than the one Desktop was shown, so the editor offered answer.
  const cli = fakeCli({ rights: rightsOk(4, {}, ["publish"]) });
  await mount(cli);
  await setValue("project-shell right", "answer");
  cli.refuse("rightsSet", 'Rights not saved: classes.project-shell is a floor class and cannot be set to "answer". Nothing was written.');
  await click("Save rights");

  const alert = host.querySelector('[data-rights-error][role="alert"]');
  expect(alert?.textContent).toContain("project-shell");
  expect(field("project-shell right").getAttribute("aria-invalid")).toBe("true");
  expect(field("publish right").getAttribute("aria-invalid")).toBeNull();
  expect(text()).toContain("Revision 4");
  expect(text()).toContain("Saved: default");

  await setValue("project-shell right", "suggest-only");
  await click("Save rights");
  expect(cli.count("rightsSet")).toBe(2);
  expect(JSON.parse(cli.calls.filter(([verb]) => verb === "rightsSet")[1]![1] as string).classes).toEqual({ "project-shell": "suggest-only" });
  expect(text()).toContain("Revision 5");
  expect(host.querySelector('[data-rights-error][role="alert"]')).toBeNull();
  expect(field("project-shell right").value).toBe("suggest-only");
});

test("a per-project override is saved under the project and shown when that project is chosen", async () => {
  // A project keryx knows (`status --json` `projects`) is one the picker offers.
  const cli = fakeCli({ rights: rightsOk(1, {}), status: { projects: ["/work/app"], sessions: [{ sessionId: "s1", name: "app", project: "/work/app", source: "claude", pendingCount: 0 }] } });
  await mount(cli);
  await setValue("Project path", "/work/app");
  await click("Add project");
  expect(field("Rights scope").value).toBe("/work/app");
  await setValue("read-only-tool right", "answer");
  await click("Save rights");
  const sent = JSON.parse(cli.calls.find(([verb]) => verb === "rightsSet")![1] as string) as { projects: unknown; classes: unknown };
  expect(sent.projects).toEqual({ "/work/app": { "read-only-tool": "answer" } });
  expect(sent.classes).toEqual({});
  expect(text()).toContain("Revision 2");
  expect(field("Rights scope").value).toBe("/work/app");
  expect(field("read-only-tool right").value).toBe("answer");
});

test("an invalid bot token is refused inline at the token field and the token stays not set until a corrected retry", async () => {
  const cli = fakeCli();
  await mount(cli);
  cli.refuse("setToken", "That does not look like a Telegram bot token (digits, a colon, then the secret). Nothing was saved.");
  await setValue("Bot token", "not-a-token");
  await click("Save Telegram");
  expect(errorOf("Bot token")).toContain("bot token");
  expect(text()).toContain("Bot token: not set");
  expect(text()).not.toContain("not-a-token");

  await setValue("Bot token", "123456:ABCdef");
  await click("Save Telegram");
  expect(cli.calls.filter(([verb]) => verb === "setToken")).toEqual([["setToken", "not-a-token"], ["setToken", "123456:ABCdef"]]);
  expect(field("Bot token").value).toBe("");
  expect(errorOf("Bot token")).toBe("");
  expect(text()).toContain("Bot token: set");
});

test("the chat id and allowed users are sent together, and a wrong chat id is named before anything runs", async () => {
  const cli = fakeCli();
  await mount(cli);
  await setValue("Chat id", "abc");
  await setValue("Allowed user ids", "11, 12");
  await click("Save Telegram");
  expect(errorOf("Chat id")).toContain("Chat id");
  expect(cli.count("setChat")).toBe(0);

  await setValue("Chat id", "-1001234");
  await setValue("Topic name", "Ops");
  await click("Save Telegram");
  // Each write carries what this tab read: no chat, no users, no topic (review r1 F-011).
  expect(cli.calls.filter(([verb]) => verb === "setChat" || verb === "setTopic")).toEqual([
    ["setChat", -1001234, [11, 12], { chatId: null, userIds: [] }],
    ["setTopic", "Ops", ""],
  ]);
  expect(field("Chat id").value).toBe("-1001234");
  expect(field("Allowed user ids").value).toBe("11, 12");
  expect(field("Topic name").value).toBe("Ops");
  expect(button("Save Telegram").disabled).toBe(true);
  // Loaded, then read back after the save. No re-read before a write: keryx checks the values this tab read where it
  // writes (review r1 F-011).
  expect(cli.count("configShow")).toBe(2);
});

test("a start failure is shown inline and the stopped state stays; a retry starts once", async () => {
  const cli = fakeCli();
  await mount(cli);
  cli.refuse("start", "Assistant could not be started: The assistant config is invalid: tiers.triage must be \"light\" or \"standard\".");
  await click("Start");
  const alert = host.querySelector('[data-process-error][role="alert"]');
  expect(alert?.textContent).toContain("tiers.triage");
  expect(text()).toContain("Stopped");
  await click("Start");
  expect(cli.count("start")).toBe(2);
  expect(text()).toContain("Running (pid 77)");
  expect(host.querySelector('[data-process-error][role="alert"]')).toBeNull();
});

// ---- review r1 F-010: a cleared field is not a change, and the screen never shows a value other than the saved one ----

test("F-010: a cleared topic, chat id, users and deadline keep showing the saved value and say that a blank field keeps it", async () => {
  const cli = fakeCli({ config: { ...defaultConfig(), deadlineSeconds: 600, telegram: { chatId: -100777, allowedUserIds: [11, 12], topicName: "Ops" } } });
  await mount(cli);
  await setValue("Topic name", "");
  await setValue("Chat id", "");
  await setValue("Allowed user ids", "");
  await setValue("Deadline (seconds)", "");
  const hintOf = (label: string) => document.getElementById(field(label).getAttribute("aria-describedby")!.split(" ")[0]!)?.textContent ?? "";
  expect(hintOf("Topic name")).toContain("Saved: Ops. A blank field keeps it");
  expect(hintOf("Chat id")).toContain("Saved: -100777. A blank field keeps it");
  expect(hintOf("Allowed user ids")).toContain("Saved: 11, 12. A blank field keeps it");
  expect(hintOf("Deadline (seconds)")).toContain("Saved: 600. A blank field keeps it");
  expect(hintOf("Topic name")).not.toContain("Blank: the default");
  expect((field("Topic name") as HTMLInputElement).placeholder).toBe("Ops");
  expect((field("Chat id") as HTMLInputElement).placeholder).toBe("-100777");
  expect((field("Deadline (seconds)") as HTMLInputElement).placeholder).toBe("600");
});

test("F-010: after a save the cleared fields show what keryx still holds, never Default or Not set", async () => {
  const cli = fakeCli({ config: { ...defaultConfig(), telegram: { chatId: -100777, allowedUserIds: [11, 12], topicName: "Ops" } } });
  await mount(cli);
  await setValue("Topic name", "");
  await setValue("Allowed user ids", "");
  await setValue("Chat id", "-100222");
  await click("Save Telegram");
  // The blank users field keeps the saved list and the topic is not touched.
  expect(cli.calls.filter(([verb]) => verb === "setChat" || verb === "setTopic" || verb === "setUsers")).toEqual([
    ["setChat", -100222, [11, 12], { chatId: -100777, userIds: [11, 12] }],
  ]);
  expect(field("Topic name").value).toBe("Ops");
  expect(field("Allowed user ids").value).toBe("11, 12");
  expect(field("Chat id").value).toBe("-100222");
  expect(cli.state.config.telegram.topicName).toBe("Ops");
});

// ---- review r1 F-011: a write never overwrites another editor's change ----

test("F-011: rights changed elsewhere since the tab loaded are not overwritten; the conflict is shown, the saved levels reload beside the kept edit", async () => {
  const cli = fakeCli({ rights: rightsOk(4, { classes: { "project-write": "never" } }) });
  await mount(cli);
  await setValue("project-shell right", "never");
  // Another window (or the CLI) saves revision 5 after this tab loaded.
  cli.state.rights = rightsOk(5, { classes: { publish: "never" }, breaker: { consecutive: 9, flood: 99 }, revision: 5 });
  await click("Save rights");
  // The write carries the revision this tab read, and keryx refuses it: nothing was written.
  expect(cli.calls.filter(([verb]) => verb === "rightsSet").map((call) => call[2])).toEqual([4]);
  expect(cli.state.rights).toMatchObject({ revision: 5, rights: { classes: { publish: "never" } } });
  const alert = host.querySelector('[data-rights-error][role="alert"]');
  expect(alert?.textContent).toContain("changed since this tab loaded");
  expect(alert?.textContent).toContain("revision 5");
  expect(alert?.textContent).toContain("Nothing was overwritten");
  expect(text()).toContain("Revision 5");
  // Review r2 F-049: the operator's edit stays; the untouched rows take what is saved now.
  expect(field("project-shell right").value).toBe("never");
  expect(field("publish right").value).toBe("never");
  expect(field("project-write right").value).toBe("");

  // Saved again on purpose, it writes the edit over revision 5 and keeps the other editor's keys.
  await click("Save rights");
  const writes = cli.calls.filter(([verb]) => verb === "rightsSet");
  expect(writes.map((call) => call[2])).toEqual([4, 5]);
  const sent = JSON.parse(writes[1]![1] as string) as { classes: unknown; breaker: unknown };
  expect(sent.classes).toEqual({ publish: "never", "project-shell": "never" });
  expect(sent.breaker).toEqual({ consecutive: 9, flood: 99 });
  expect(text()).toContain("Revision 6");
});

test("F-011: a rights save racing another editor's write is refused where it writes, not only by a re-read before it", async () => {
  const cli = fakeCli({ rights: rightsOk(4, { classes: { "project-write": "never" } }) });
  await mount(cli);
  await setValue("project-shell right", "never");
  // The other editor writes revision 5 (publish=never, breaker 9/99) while this save is on its way to keryx.
  const release = cli.hold("rightsSet");
  await React.act(async () => { button("Save rights").click(); });
  await settle();
  cli.state.rights = rightsOk(5, { classes: { publish: "never" }, breaker: { consecutive: 9, flood: 99 }, revision: 5 });
  release();
  await settle();
  expect(cli.state.rights).toMatchObject({ revision: 5, rights: { classes: { publish: "never" }, breaker: { consecutive: 9, flood: 99 } } });
  expect(host.querySelector('[data-rights-error][role="alert"]')?.textContent).toContain("changed since this tab loaded");
  expect(field("project-shell right").value).toBe("never");
});

test("F-011: a chat id save does not write back a user list another editor changed; the conflict is shown, the edit stays and the untouched field reloads", async () => {
  const cli = fakeCli({ config: { ...defaultConfig(), telegram: { chatId: -100777, allowedUserIds: [11, 12], topicName: null } } });
  await mount(cli);
  await setValue("Chat id", "-100222");
  cli.state.config.telegram = { ...cli.state.config.telegram, allowedUserIds: [11] };
  await click("Save Telegram");
  // The write carried what this tab read, and keryx refused it: nothing was written.
  expect(cli.calls.filter(([verb]) => verb === "setChat")).toEqual([["setChat", -100222, [11, 12], { chatId: -100777, userIds: [11, 12] }]]);
  expect(cli.state.config.telegram).toMatchObject({ chatId: -100777, allowedUserIds: [11] });
  // A condition of the whole section is said at section level, not as an error of the Chat id field (review F-049).
  expect(sectionError("Telegram: the assistant's own bot")).toContain("changed elsewhere");
  expect(errorOf("Chat id")).toBe("");
  expect(field("Allowed user ids").value).toBe("11");
  // Review r2 F-049: the operator's chat id stays, with what is saved beside it.
  expect(field("Chat id").value).toBe("-100222");
  expect(hintOf("Chat id")).toContain("Saved: -100777");

  await click("Save Telegram");
  expect(cli.calls.filter(([verb]) => verb === "setChat").at(-1)).toEqual(["setChat", -100222, [11], { chatId: -100777, userIds: [11] }]);
  expect(cli.state.config.telegram.allowedUserIds).toEqual([11]);
});

// Port of the recheck scenario t22 (review r1 F-011, Telegram half): the other editor's `telegram set-users 11` lands
// after Settings read the users and before its `set-chat` runs. A re-read before the write cannot see it; keryx's
// check inside its write lock does.
test("F-011: a Telegram save racing another editor's users change is refused where it writes; the edit stays and Save again writes over the users now saved", async () => {
  const cli = fakeCli({ config: { ...defaultConfig(), telegram: { chatId: -100111, allowedUserIds: [11, 12], topicName: null } } });
  await mount(cli);
  await setValue("Chat id", "-100222");
  const release = cli.hold("setChat");
  await React.act(async () => { button("Save Telegram").click(); });
  await settle();
  cli.state.config.telegram = { ...cli.state.config.telegram, allowedUserIds: [11] };
  release();
  await settle();
  // The other editor's users stay; nothing was written.
  expect(cli.state.config.telegram).toMatchObject({ chatId: -100111, allowedUserIds: [11] });
  expect(sectionError("Telegram: the assistant's own bot")).toContain("changed elsewhere");
  expect(sectionError("Telegram: the assistant's own bot")).toContain("Nothing was overwritten");
  expect(errorOf("Chat id")).toBe("");
  expect(field("Chat id").value).toBe("-100222");
  expect(field("Allowed user ids").value).toBe("11");

  await click("Save Telegram");
  expect(cli.calls.filter(([verb]) => verb === "setChat").at(-1)).toEqual(["setChat", -100222, [11], { chatId: -100111, userIds: [11] }]);
  expect(cli.state.config.telegram).toMatchObject({ chatId: -100222, allowedUserIds: [11] });
  expect(sectionError("Telegram: the assistant's own bot")).toBe("");
});

test("F-011: a users-only save and a topic save carry the list and the name this tab read", async () => {
  const cli = fakeCli({ config: { ...defaultConfig(), telegram: { chatId: -100111, allowedUserIds: [11, 12], topicName: "Ops" } } });
  await mount(cli);
  await setValue("Allowed user ids", "11, 13");
  await setValue("Topic name", "Desk");
  const release = cli.hold("setTopic");
  await React.act(async () => { button("Save Telegram").click(); });
  await settle();
  // Another editor renames the topic after the users were saved and before the topic write runs.
  cli.state.config.telegram = { ...cli.state.config.telegram, topicName: "Team" };
  release();
  await settle();
  expect(cli.calls.filter(([verb]) => verb === "setUsers" || verb === "setTopic")).toEqual([
    ["setUsers", [11, 13], [11, 12]],
    ["setTopic", "Desk", "Ops"],
  ]);
  expect(cli.state.config.telegram).toMatchObject({ allowedUserIds: [11, 13], topicName: "Team" });
  expect(sectionError("Telegram: the assistant's own bot")).toContain("changed elsewhere");
  // The saved users show what keryx holds; the refused topic keeps the edit, with the name saved elsewhere beside it.
  expect(field("Allowed user ids").value).toBe("11, 13");
  expect(field("Topic name").value).toBe("Desk");
  expect(hintOf("Topic name")).toContain("Saved elsewhere: Team");
});

test("F-011: a Model and timing save racing another editor's write is refused where it writes; the edit stays and Save again writes it", async () => {
  const cli = fakeCli();
  await mount(cli);
  await setValue("Deadline (seconds)", "300");
  const release = cli.hold("configSet");
  await React.act(async () => { button("Save model and timing").click(); });
  await settle();
  cli.state.config.deadlineSeconds = 600;
  release();
  await settle();
  expect(cli.calls.filter(([verb]) => verb === "configSet")).toEqual([["configSet", "deadlineSeconds", "300", "120"]]);
  expect(cli.state.config.deadlineSeconds).toBe(600);
  expect(sectionError("Model and timing")).toContain("changed elsewhere");
  expect(sectionError("Model and timing")).toContain("Nothing was overwritten");
  expect(errorOf("Deadline (seconds)")).toBe("");
  expect(field("Deadline (seconds)").value).toBe("300");
  expect(hintOf("Deadline (seconds)")).toContain("Saved elsewhere: 600");

  await click("Save model and timing");
  expect(cli.calls.filter(([verb]) => verb === "configSet").at(-1)).toEqual(["configSet", "deadlineSeconds", "300", "600"]);
  expect(cli.state.config.deadlineSeconds).toBe(300);
  expect(sectionError("Model and timing")).toBe("");
});

// ---- review r1 F-064: the assistant chat's own provider and model ----

const MODELS: ReviewLaunchModel[] = [
  { provider: "anthropic", model: "opus", label: "Opus" },
  { provider: "anthropic", model: "sonnet", label: "Sonnet" },
  { provider: "ollama", model: "qwen", label: "Qwen" },
];

test("F-064: Provider and Model offer the app's model choices and save through chat.provider and chat.model", async () => {
  const cli = fakeCli();
  await mount(cli, MODELS);
  expect(Array.from((field("Chat provider") as HTMLSelectElement).options).map((o) => o.value)).toEqual(["", "anthropic", "ollama"]);
  expect((field("Chat model") as HTMLSelectElement).disabled).toBe(true);
  await setValue("Chat provider", "anthropic");
  expect(Array.from((field("Chat model") as HTMLSelectElement).options).map((o) => o.value)).toEqual(["", "opus", "sonnet"]);
  await setValue("Chat model", "sonnet");
  await click("Save chat model");
  // One `config set-chat-model` over the pair this tab read (review r2 F-018), never two `config set` calls.
  expect(cli.calls.filter(([verb]) => verb === "setChatModel")).toEqual([["setChatModel", { provider: "anthropic", model: "sonnet" }, { provider: "", model: "" }]]);
  expect(cli.count("configSet")).toBe(0);
  expect(cli.state.config.chat).toEqual({ provider: "anthropic", model: "sonnet" });
  expect(field("Chat model").value).toBe("sonnet");
  expect(button("Save chat model").disabled).toBe(true);
  expect(text()).toContain("next session");
});

test("F-064: without a model list (the welcome screen) both are typed, a saved choice shows, and clearing it sends an empty pair", async () => {
  const cli = fakeCli({ config: { ...defaultConfig(), chat: { provider: "ollama", model: "qwen" } } });
  await mount(cli);
  expect(field("Chat provider").value).toBe("ollama");
  expect(field("Chat model").value).toBe("qwen");
  await setValue("Chat model", "");
  await setValue("Chat provider", "");
  await click("Save chat model");
  expect(cli.calls.filter(([verb]) => verb === "setChatModel")).toEqual([["setChatModel", { provider: "", model: "" }, { provider: "ollama", model: "qwen" }]]);
  expect(cli.state.config.chat).toEqual({ provider: null, model: null });
});

test("F-064: a refused chat model names the field and keeps the saved choice; a model without a provider is refused before anything runs", async () => {
  const cli = fakeCli({ config: { ...defaultConfig(), chat: { provider: "ollama", model: "qwen" } } });
  await mount(cli);
  cli.refuse("setChatModel", "Not saved: chat.model must be empty or a name of at most 200 characters with no spaces. config.json is unchanged.");
  await setValue("Chat model", "bad name");
  await click("Save chat model");
  expect(errorOf("Chat model")).toContain("chat.model");
  expect(errorOf("Chat provider")).toBe("");
  expect(text()).toContain("Saved: qwen");
  expect(cli.state.config.chat?.model).toBe("qwen");

  await setValue("Chat provider", "");
  await click("Save chat model");
  expect(errorOf("Chat model")).toContain("provider");
  // Nothing ran for the second save.
  expect(cli.calls.filter(([verb]) => verb === "setChatModel")).toEqual([["setChatModel", { provider: "ollama", model: "bad name" }, { provider: "ollama", model: "qwen" }]]);
});

// ---- review r2 F-014 / F-032 (owner decision 2026-12-16): Settings never offers or saves a half pair ----

test("R2 F-014: a provider without a model is refused before anything runs, whether it is picked or typed", async () => {
  const picked = fakeCli();
  await mount(picked, MODELS);
  await setValue("Chat provider", "anthropic");
  await click("Save chat model");
  expect(errorOf("Chat model")).toContain("model");
  expect(picked.count("setChatModel")).toBe(0);
  expect(picked.state.config.chat?.provider ?? null).toBeNull();

  // Choosing the model completes the pair and the save goes through.
  await setValue("Chat model", "opus");
  await click("Save chat model");
  expect(picked.calls.filter(([verb]) => verb === "setChatModel")).toEqual([["setChatModel", { provider: "anthropic", model: "opus" }, { provider: "", model: "" }]]);
});

test("R2 F-014: typed fields (no model list) refuse a lone provider too, and a saved pair can still be cleared whole", async () => {
  const cli = fakeCli({ config: { ...defaultConfig(), chat: { provider: "ollama", model: "qwen" } } });
  await mount(cli);
  await setValue("Chat model", "");
  await click("Save chat model");
  expect(errorOf("Chat model")).toContain("model");
  expect(cli.count("setChatModel")).toBe(0);
  expect(cli.state.config.chat).toEqual({ provider: "ollama", model: "qwen" });

  await setValue("Chat provider", "");
  await click("Save chat model");
  expect(cli.calls.filter(([verb]) => verb === "setChatModel")).toEqual([["setChatModel", { provider: "", model: "" }, { provider: "ollama", model: "qwen" }]]);
});

// ---- review r2 F-001 / F-018: provider and model are one pair, written in one locked edit ----

test("R2 F-001: changing only the model writes the provider with it", async () => {
  const cli = fakeCli({ config: { ...defaultConfig(), chat: { provider: "anthropic", model: "opus" } } });
  await mount(cli, MODELS);
  await setValue("Chat model", "sonnet");
  await click("Save chat model");
  expect(cli.calls.filter(([verb]) => verb === "setChatModel")).toEqual([["setChatModel", { provider: "anthropic", model: "sonnet" }, { provider: "anthropic", model: "opus" }]]);
  expect(cli.state.config.chat).toEqual({ provider: "anthropic", model: "sonnet" });
});

test("R2 F-018: a new pair is stored in one write, so a New chat never reads a pair nobody chose", async () => {
  // Port of the recheck scenario: anthropic/opus -> ollama/qwen, reading the stored pair after every write.
  const cli = fakeCli({ config: { ...defaultConfig(), chat: { provider: "anthropic", model: "opus" } } });
  await mount(cli, MODELS);
  await setValue("Chat provider", "ollama");
  await setValue("Chat model", "qwen");
  await click("Save chat model");
  expect(cli.storedPairs).toEqual(["ollama/qwen"]);
  expect(cli.state.config.chat).toEqual({ provider: "ollama", model: "qwen" });
});

test("R2 F-018: a refused pair writes neither key, so no mixed pair stays and nothing has to be put back", async () => {
  const cli = fakeCli({ config: { ...defaultConfig(), chat: { provider: "ollama", model: "qwen" } } });
  await mount(cli, MODELS);
  cli.refuse("setChatModel", "Not saved: chat.model is not known to anthropic. config.json is unchanged.");
  await setValue("Chat provider", "anthropic");
  await setValue("Chat model", "sonnet");
  await click("Save chat model");
  expect(cli.count("setChatModel")).toBe(1);
  expect(cli.count("configSet")).toBe(0);
  expect(cli.storedPairs).toEqual([]);
  expect(cli.state.config.chat).toEqual({ provider: "ollama", model: "qwen" });
  expect(errorOf("Chat model")).toContain("chat.model");
  // The refused choice stays for correction, beside what is saved.
  expect(field("Chat provider").value).toBe("anthropic");
  expect(text()).toContain("Saved: ollama");
});

test("R2 F-018: a chat model switched while the save runs is refused inside the write, not overwritten", async () => {
  const cli = fakeCli({ config: { ...defaultConfig(), chat: { provider: "anthropic", model: "opus" } } });
  await mount(cli, MODELS);
  await setValue("Chat model", "sonnet");
  const release = cli.hold("setChatModel");
  await React.act(async () => { button("Save chat model").click(); });
  await settle();
  // The assistant chat's own model switch lands between this tab's read and its write.
  cli.state.config.chat = { provider: "ollama", model: "qwen" };
  release();
  await settle();
  expect(cli.state.config.chat).toEqual({ provider: "ollama", model: "qwen" });
  expect(sectionError("Assistant chat model")).toContain("changed elsewhere");
  expect(sectionError("Assistant chat model")).toContain("Nothing was overwritten");
});

// ---- review r2 F-049: a changed-elsewhere refusal keeps the operator's draft, with the newly saved value beside it ----

test("R2 F-049: a chat model switched elsewhere keeps the operator's pick, shows the pair saved elsewhere, and Save again writes the pick over it", async () => {
  // Port of the recheck scenario f001b: the tab read anthropic/opus, the chat switched to ollama/qwen, the operator picks sonnet.
  const cli = fakeCli({ config: { ...defaultConfig(), chat: { provider: "anthropic", model: "opus" } } });
  await mount(cli, MODELS);
  cli.state.config.chat = { provider: "ollama", model: "qwen" };
  await setValue("Chat model", "sonnet");
  await click("Save chat model");
  expect(cli.state.config.chat).toEqual({ provider: "ollama", model: "qwen" });
  expect(sectionError("Assistant chat model")).toContain("changed elsewhere");
  expect(sectionError("Assistant chat model")).toContain("Nothing was overwritten");
  expect(field("Chat provider").value).toBe("anthropic");
  expect(field("Chat model").value).toBe("sonnet");
  expect(hintOf("Chat provider")).toContain("Saved elsewhere: ollama");
  expect(hintOf("Chat model")).toContain("Saved elsewhere: qwen");

  // A second Save writes the pick, expecting the pair it has just read.
  await click("Save chat model");
  expect(cli.calls.filter(([verb]) => verb === "setChatModel").at(-1)).toEqual(["setChatModel", { provider: "anthropic", model: "sonnet" }, { provider: "ollama", model: "qwen" }]);
  expect(cli.state.config.chat).toEqual({ provider: "anthropic", model: "sonnet" });
  expect(sectionError("Assistant chat model")).toBe("");
  expect(hintOf("Chat model")).not.toContain("Saved");
});

test("R2 F-049: a Telegram topic changed elsewhere keeps the operator's name, shows the one saved elsewhere, and Save again writes it", async () => {
  const cli = fakeCli({ config: { ...defaultConfig(), telegram: { chatId: null, allowedUserIds: [], topicName: "Ops" } } });
  await mount(cli);
  cli.state.config.telegram = { ...cli.state.config.telegram, topicName: "Desk" };
  await setValue("Topic name", "Team");
  await click("Save Telegram");
  // Refused by keryx over the name this tab read: nothing was written.
  expect(cli.state.config.telegram.topicName).toBe("Desk");
  expect(field("Topic name").value).toBe("Team");
  expect(hintOf("Topic name")).toContain("Saved elsewhere: Desk");
  await click("Save Telegram");
  expect(cli.calls.filter(([verb]) => verb === "setTopic")).toEqual([["setTopic", "Team", "Ops"], ["setTopic", "Team", "Desk"]]);
  expect(cli.state.config.telegram.topicName).toBe("Team");
});

test("R2 F-049: a deadline changed elsewhere keeps the operator's value, shows the one saved elsewhere, and Save again writes it", async () => {
  const cli = fakeCli();
  await mount(cli);
  cli.state.config.deadlineSeconds = 600;
  await setValue("Deadline (seconds)", "300");
  await click("Save model and timing");
  // Refused by keryx over the value this tab read: nothing was written.
  expect(cli.state.config.deadlineSeconds).toBe(600);
  expect(field("Deadline (seconds)").value).toBe("300");
  expect(hintOf("Deadline (seconds)")).toContain("Saved elsewhere: 600");
  await click("Save model and timing");
  expect(cli.calls.filter(([verb]) => verb === "configSet")).toEqual([["configSet", "deadlineSeconds", "300", "120"], ["configSet", "deadlineSeconds", "300", "600"]]);
  expect(cli.state.config.deadlineSeconds).toBe(300);
});

test("R2 F-049: a rights level changed elsewhere keeps the operator's level and shows the one saved elsewhere beside it", async () => {
  const cli = fakeCli({ rights: rightsOk(4, { classes: { "project-write": "never" } }) });
  await mount(cli);
  await setValue("project-write right", "answer");
  cli.state.rights = rightsOk(5, { classes: { "project-write": "suggest-only" }, revision: 5 });
  await click("Save rights");
  expect(field("project-write right").value).toBe("answer");
  expect(text()).toContain("Saved elsewhere: suggest-only");
  await click("Save rights");
  expect(cli.state.rights).toMatchObject({ revision: 6, rights: { classes: { "project-write": "answer" } } });
});

// ---- review F-175: Model and timing and the Telegram topic write only what the operator changed, over what they read ----

test("F-175: a deadline changed elsewhere is not written back when a tier is saved, even after another section re-read the settings", async () => {
  const cli = fakeCli();
  await mount(cli);
  expect(field("Deadline (seconds)").value).toBe("120");
  // The CLI sets the deadline after the tab loaded; a Telegram save then re-reads the settings every section shares.
  cli.state.config.deadlineSeconds = 600;
  await setValue("Topic name", "Ops");
  await click("Save Telegram");
  expect(cli.state.config.telegram.topicName).toBe("Ops");
  // The untouched deadline is not an edit: Save stays off.
  expect(button("Save model and timing").disabled).toBe(true);

  await setValue("Triage tier", "standard");
  await click("Save model and timing");
  expect(cli.calls.filter(([verb]) => verb === "configSet")).toEqual([["configSet", "tiers.triage", "standard", "light"]]);
  expect(cli.state.config.deadlineSeconds).toBe(600);
  // After the save the untouched field shows what keryx holds.
  expect(field("Deadline (seconds)").value).toBe("600");
});

test("F-175: a deadline changed elsewhere since the tab loaded is not overwritten; the conflict is said at section level and the saved value reloads beside the edit", async () => {
  const cli = fakeCli();
  await mount(cli);
  cli.state.config.deadlineSeconds = 600;
  await setValue("Deadline (seconds)", "300");
  await click("Save model and timing");
  // The write carried the value this tab read (120) and keryx refused it.
  expect(cli.calls.filter(([verb]) => verb === "configSet")).toEqual([["configSet", "deadlineSeconds", "300", "120"]]);
  expect(cli.state.config.deadlineSeconds).toBe(600);
  expect(sectionError("Model and timing")).toContain("changed elsewhere");
  expect(sectionError("Model and timing")).toContain("Nothing was overwritten");
  expect(errorOf("Deadline (seconds)")).toBe("");
  // The edit stays (review r2 F-049); what is saved now is beside it.
  expect(field("Deadline (seconds)").value).toBe("300");
  expect(hintOf("Deadline (seconds)")).toContain("600");

  // Saved again on purpose, it writes once, over the value now read.
  await click("Save model and timing");
  expect(cli.calls.filter(([verb]) => verb === "configSet").at(-1)).toEqual(["configSet", "deadlineSeconds", "300", "600"]);
  expect(cli.state.config.deadlineSeconds).toBe(300);
  expect(sectionError("Model and timing")).toBe("");
});

test("F-175: a Model and timing conflict whose re-read then fails writes nothing, says so at section level and keeps the edit", async () => {
  const cli = fakeCli();
  await mount(cli);
  await setValue("Judgement tier", "light");
  cli.state.config.tiers.judgement = "light";
  cli.refuse("configShow", "config show failed");
  await click("Save model and timing");
  expect(cli.count("configSet")).toBe(1);
  expect(sectionError("Model and timing")).toContain("changed elsewhere");
  expect(sectionError("Model and timing")).toContain("could not be re-read");
  expect(errorOf("Judgement tier")).toBe("");
  expect(field("Judgement tier").value).toBe("light");
});

test("F-175 (W2-F1): a topic changed elsewhere is not written back when the token is saved", async () => {
  const cli = fakeCli({ config: { ...defaultConfig(), telegram: { chatId: null, allowedUserIds: [], topicName: "Ops" } } });
  await mount(cli);
  // The CLI renames the topic; a Model and timing save then re-reads the settings every section shares.
  cli.state.config.telegram = { ...cli.state.config.telegram, topicName: "Desk" };
  await setValue("Deadline (seconds)", "300");
  await click("Save model and timing");
  await setValue("Bot token", "123456:ABCdef");
  await click("Save Telegram");
  expect(cli.count("setToken")).toBe(1);
  expect(cli.count("setTopic")).toBe(0);
  expect(cli.state.config.telegram.topicName).toBe("Desk");
  expect(field("Topic name").value).toBe("Desk");
});

test("F-175 (W2-F1): a topic changed elsewhere since the tab loaded is not overwritten; the conflict is said at section level and the edit stays", async () => {
  const cli = fakeCli({ config: { ...defaultConfig(), telegram: { chatId: null, allowedUserIds: [], topicName: "Ops" } } });
  await mount(cli);
  cli.state.config.telegram = { ...cli.state.config.telegram, topicName: "Desk" };
  await setValue("Topic name", "Team");
  await click("Save Telegram");
  // The write carried the name this tab read and keryx refused it.
  expect(cli.calls.filter(([verb]) => verb === "setTopic")).toEqual([["setTopic", "Team", "Ops"]]);
  expect(cli.state.config.telegram.topicName).toBe("Desk");
  expect(sectionError("Telegram: the assistant's own bot")).toContain("changed elsewhere");
  expect(errorOf("Topic name")).toBe("");
  expect(errorOf("Chat id")).toBe("");
  expect(field("Topic name").value).toBe("Team");

  await click("Save Telegram");
  expect(cli.calls.filter(([verb]) => verb === "setTopic").at(-1)).toEqual(["setTopic", "Team", "Desk"]);
  expect(cli.state.config.telegram.topicName).toBe("Team");
});

// ---- review r2 F-049: the chat model's section-wide conditions are said at section level ----

test("R2 F-049: a chat model conflict, and a re-read after it that fails, are section alerts, never an error of the Chat provider field", async () => {
  const cli = fakeCli({ config: { ...defaultConfig(), chat: { provider: "anthropic", model: "opus" } } });
  await mount(cli, MODELS);
  await setValue("Chat model", "sonnet");
  cli.state.config.chat = { provider: "ollama", model: "qwen" };
  cli.refuse("configShow", "config show failed");
  await click("Save chat model");
  expect(cli.count("setChatModel")).toBe(1);
  expect(cli.count("configSet")).toBe(0);
  expect(cli.state.config.chat).toEqual({ provider: "ollama", model: "qwen" });
  expect(sectionError("Assistant chat model")).toContain("changed elsewhere");
  expect(sectionError("Assistant chat model")).toContain("could not be re-read");
  expect(errorOf("Chat provider")).toBe("");
  expect(field("Chat provider").getAttribute("aria-invalid")).toBeNull();
  expect(field("Chat model").value).toBe("sonnet");

  await click("Save chat model");
  expect(sectionError("Assistant chat model")).toContain("changed elsewhere");
  expect(errorOf("Chat provider")).toBe("");
  expect(field("Chat provider").getAttribute("aria-invalid")).toBeNull();
  expect(hintOf("Chat model")).toContain("Saved elsewhere: qwen");
});

// ---- review F-177: a rights reload never leaves the editor scoped to a project the list does not show ----

test("F-177: after a rights conflict the operator's new project stays in the draft, the list and the scope", async () => {
  const cli = fakeCli({ rights: rightsOk(4, {}), status: { projects: ["/tmp/p"], sessions: [{ sessionId: "s1", name: "p", project: "/tmp/p", source: "claude", pendingCount: 0 }] } });
  await mount(cli);
  await setValue("Project path", "/tmp/p");
  await click("Add project");
  await setValue("read-only-tool right", "never");
  expect(field("Rights scope").value).toBe("/tmp/p");
  cli.state.rights = rightsOk(5, { classes: { publish: "never" }, revision: 5 });
  await click("Save rights");
  expect(cli.state.rights).toMatchObject({ revision: 5 });
  expect(host.querySelector('[data-rights-error][role="alert"]')?.textContent).toContain("changed since this tab loaded");
  // The project is part of the kept edit, so the scope stays on it and the list offers it.
  expect(field("Rights scope").value).toBe("/tmp/p");
  expect(Array.from((field("Rights scope") as HTMLSelectElement).options).map((o) => o.value)).toEqual(["", "/tmp/p"]);
  expect(field("read-only-tool right").value).toBe("never");
});

test("F-177: a project the operator did not touch and another editor removed leaves the list, and the scope goes back to All projects", async () => {
  const cli = fakeCli({ rights: rightsOk(4, { projects: { "/work/old": { publish: "never" } } }) });
  await mount(cli);
  await setValue("Default right", "never");
  await setValue("Rights scope", "/work/old");
  cli.state.rights = rightsOk(5, { revision: 5 });
  await click("Save rights");
  expect(host.querySelector('[data-rights-error][role="alert"]')?.textContent).toContain("changed since this tab loaded");
  expect(field("Rights scope").value).toBe("");
  expect(Array.from((field("Rights scope") as HTMLSelectElement).options).map((o) => o.value)).toEqual([""]);
  expect(field("Default right").value).toBe("never");
});

// ---- review r1 F-038, F-046 ----

const telegramSection = () => {
  const section = Array.from(host.querySelectorAll("section")).find((s) => s.querySelector("h2")?.textContent?.startsWith("Telegram"));
  if (!section) throw new Error("no Telegram section");
  return section;
};

test("F-038: a failed status read ends the Telegram section's spinner, and the tab's one Retry reads it again", async () => {
  const cli = fakeCli({ status: { tokenSet: true, telegram: "configured" } });
  cli.refuse("status", "spawn failed: keryx not found");
  await mount(cli);

  const section = telegramSection();
  expect(section.querySelector('[aria-busy="true"]')).toBeNull();
  expect(section.textContent).not.toContain("Checking the Telegram status");
  expect(section.textContent).toContain("Status unavailable");

  await click("Retry");
  expect(cli.count("status")).toBe(2);
  expect(telegramSection().textContent).not.toContain("Status unavailable");
  expect(telegramSection().textContent).toContain("Configured");
});

// ---- review 2026-12-16 UX-102: one failed status read, one banner, one Retry that shows it runs ----

test("UX-102: a failed status read shows one alert and one Retry, and Retry is busy while it reads", async () => {
  const cli = fakeCli({ status: { tokenSet: true, telegram: "configured" } });
  cli.refuse("status", "spawn failed: keryx not found");
  await mount(cli);

  const alerts = Array.from(host.querySelectorAll('[role="alert"]')).filter((el) => el.textContent?.includes("spawn failed"));
  expect(alerts).toHaveLength(1);
  const retries = Array.from(host.querySelectorAll("button")).filter((b) => b.textContent?.trim() === "Retry");
  expect(retries).toHaveLength(1);

  cli.refuse("status", "spawn failed: keryx not found");
  const release = cli.hold("status");
  await React.act(async () => { retries[0]!.click(); });
  const busy = alerts[0]!.querySelector("button")!;
  expect(busy.textContent?.trim()).toBe("Retrying…");
  expect(busy.disabled).toBe(true);
  expect(busy.getAttribute("aria-busy")).toBe("true");
  release();
  await settle();
  // It failed again: the one banner stays, and Retry is offered again.
  expect(Array.from(host.querySelectorAll('[role="alert"]')).filter((el) => el.textContent?.includes("spawn failed"))).toHaveLength(1);
  expect(button("Retry").disabled).toBe(false);
});

// ---- review 2026-12-16 security-code-w3 F-001, degradation-w2 DEG-W2-002, UX-101: the rights picker's known projects ----

const scopeLabels = () => Array.from((field("Rights scope") as HTMLSelectElement).options).map((o) => o.textContent);
async function mountWith(cli: ReturnType<typeof fakeCli>, desktopProjects: import("./RightsEditor").KnownProjects) {
  await React.act(async () => { root.render(<AssistantSettings api={cli.api} desktopProjects={desktopProjects} />); });
  await settle();
}

test("F-001: the picker offers keryx's raw project keys, never the masked or clipped display copy of a session's project", async () => {
  const raw = `/Users/me/Library/CloudStorage/GoogleDrive-me@example.com/${"p".repeat(200)}`;
  const shown = `/Users/me/Library/CloudStorage/GoogleDrive-[REDACTED:email]/${"p".repeat(120)}…`;
  const cli = fakeCli({ rights: rightsOk(1, {}), status: { projects: [raw], sessions: [{ sessionId: "s1", name: "app", project: shown, source: "claude", pendingCount: 0 }] } });
  await mountWith(cli, []);
  const offered = Array.from((field("Project path") as HTMLSelectElement).options).map((o) => o.value);
  expect(offered).toEqual(["", raw]);
  await setValue("Project path", raw);
  await click("Add project");
  await setValue("read-only-tool right", "never");
  await click("Save rights");
  const sent = JSON.parse(cli.calls.find(([verb]) => verb === "rightsSet")![1] as string) as { projects: Record<string, unknown> };
  expect(Object.keys(sent.projects)).toEqual([raw]);
});

test("UX-101: a project keryx has registered, with no live session, is not called unknown", async () => {
  const cli = fakeCli({ rights: rightsOk(1, { projects: { "/work/registered": { publish: "never" } } }), status: { projects: ["/work/registered"], sessions: [] } });
  await mountWith(cli, []);
  expect(scopeLabels()).toContain("/work/registered");
  expect(scopeLabels().join()).not.toContain("unknown project");
});

test("UX-101: while the status is read, or after its read failed, no project is called unknown", async () => {
  const rights = rightsOk(1, { projects: { "/work/registered": { publish: "never" } } });
  const pending = fakeCli({ rights, status: { projects: ["/work/registered"] } });
  const release = pending.hold("status");
  await mountWith(pending, []);
  expect(scopeLabels().join()).not.toContain("unknown project");
  expect(Array.from((field("Project path") as HTMLSelectElement).options).map((o) => o.textContent)).toEqual(["Loading projects…"]);
  release();
  await settle();
  await React.act(() => root.render(null));

  const failed = fakeCli({ rights, status: { projects: ["/work/registered"] } });
  failed.refuse("status", "spawn failed: keryx not found");
  await mountWith(failed, []);
  expect(scopeLabels().join()).not.toContain("unknown project");
  await setValue("Rights scope", "/work/registered");
  expect(text()).not.toContain("Neither Desktop nor keryx knows this project");
  expect(text()).toContain("could not be checked: keryx's project list could not be read");
});

test("UX-101: once both lists are read, a project neither has is still called unknown", async () => {
  const cli = fakeCli({ rights: rightsOk(1, { projects: { "/gone/project": { publish: "never" } } }), status: { projects: ["/work/registered"] } });
  await mountWith(cli, ["/work/app"]);
  expect(scopeLabels()).toContain("/gone/project (unknown project)");
});

test("F-046: a field's hint and its error sit inside the .field label, so the grid spacing applies", async () => {
  const cli = fakeCli();
  await mount(cli);
  await setValue("Chat id", "abc");
  await click("Save Telegram");

  const wrapper = field("Chat id").closest("label.field");
  expect(wrapper).not.toBeNull();
  expect(wrapper!.querySelector(".field-hint")).not.toBeNull();
  expect(wrapper!.querySelector('.field-error[role="alert"]')).not.toBeNull();
  // The hint stays tied to the control.
  expect(hintOf("Chat id")).toContain("Saved");
  // The label's own text names the control, not the hint and the error inside it.
  expect(field("Chat id").getAttribute("aria-labelledby")).toBe(wrapper!.querySelector(".field-label")!.id);
  expect(errorOf("Chat id")).toContain("Chat id must be");
});

// ---- Requests from app sessions ----

const relayBox = () => [...host.querySelectorAll<HTMLInputElement>('label.settings-row')].find((l) => l.textContent?.includes("Send requests from app sessions"))?.querySelector("input") ?? null;

test("the app-sessions relay is on by default and is saved over the value this tab read", async () => {
  const cli = fakeCli();
  await mount(cli);
  expect(text()).toContain("Send requests from app sessions to Telegram");
  expect(relayBox()!.checked).toBe(true);
  await React.act(async () => { relayBox()!.click(); });
  await settle();
  expect(cli.calls.filter(([name]) => name === "configSet")).toEqual([["configSet", "relayDesktopSessions", "false", "true"]]);
  expect(relayBox()!.checked).toBe(false);
});

test("a keryx without the relay setting shows no toggle", async () => {
  const { relayDesktopSessions: _unused, ...older } = defaultConfig();
  await mount(fakeCli({ config: older }));
  expect(relayBox()).toBeNull();
});

// ---- Features (the assistant's switches) ----

const featureBox = (label: string) => [...host.querySelectorAll<HTMLInputElement>("label.settings-row")].find((l) => l.textContent?.includes(label))?.querySelector("input") ?? null;

test("a feature switch is saved over the value this tab read, and the tab says when it applies", async () => {
  const cli = fakeCli();
  await mount(cli);
  expect(featureBox("Project address book")!.checked).toBe(true);
  expect(featureBox("Run the chat in the background")!.checked).toBe(false);
  expect(text()).toContain("Changes apply after the assistant and Keryx Desktop restart.");
  await React.act(async () => { featureBox("Run the chat in the background")!.click(); });
  await settle();
  expect(cli.calls.filter(([name]) => name === "configSet")).toEqual([["configSet", "switches.service", "true", "false"]]);
  expect(featureBox("Run the chat in the background")!.checked).toBe(true);
  expect(text()).toContain("quit and open Keryx Desktop");
});

test("a switch an environment variable decides shows that value and cannot be changed; an older keryx shows none", async () => {
  await mount(fakeCli({ config: { ...defaultConfig(), switchesFromEnv: { addressBook: false } } }));
  expect(featureBox("Project address book")!.checked).toBe(false);
  expect(featureBox("Project address book")!.disabled).toBe(true);
  expect(text()).toContain("An environment variable keeps this off.");
  const { switches: _unused, ...older } = defaultConfig();
  await React.act(() => root.render(null));
  await mount(fakeCli({ config: older }));
  expect(featureBox("Project address book")).toBeNull();
});

for (const [name, label] of [
  ["doneCard", "One Telegram card when a session finishes"],
  ["approvalCard", "Show what an edit changes in Telegram"],
] as const) test(`the ${name} switch is shown and saved with a keryx that has it, and left out with one that does not know it`, async () => {
  await mount(fakeCli());
  expect(featureBox("Project address book")).not.toBeNull();
  expect(featureBox(label)).toBeNull();
  await React.act(() => root.render(null));
  const cli = fakeCli({ config: { ...defaultConfig(), switches: { addressBook: true, service: false, capabilities: false, [name]: false } } });
  await mount(cli);
  await React.act(async () => { featureBox(label)!.click(); });
  await settle();
  expect(cli.calls.filter(([name]) => name === "configSet")).toEqual([["configSet", `switches.${name}`, "true", "false"]]);
});
