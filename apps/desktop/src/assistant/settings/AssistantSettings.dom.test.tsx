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
    tiers: { triage: "light", judgement: "standard" },
    breaker: { consecutive: 3, flood: 20 },
    telegram: { chatId: null, allowedUserIds: [], topicName: null },
    chat: { provider: null, model: null },
  };
}

function fakeCli(initial: { status?: Partial<AssistantSettingsStatus>; rights?: AssistantRightsView; config?: AssistantConfigValues; configView?: AssistantConfigView } = {}) {
  const state = {
    status: { running: false, pid: null, telegram: "not-configured", tokenSet: false, sourcesCovered: [], sessions: [], pending: [], ...initial.status } as AssistantSettingsStatus,
    rights: initial.rights ?? rightsOk(4, { classes: { "project-write": "never" } }),
    config: initial.config ?? defaultConfig(),
  };
  const calls: Array<[Verb, ...unknown[]]> = [];
  const refusals: Partial<Record<Verb, Array<{ error: Error; when?: unknown }>>> = {};
  const gates: Partial<Record<Verb, Promise<void>>> = {};
  const ok: AssistantCliOutput = { ok: true, exitCode: 0, stdout: "", stderr: "" };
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
    configShow: () => verb("configShow", [], () => initial.configView ?? {
      schemaVersion: 1 as const, outcome: "ok" as const, path: "/data/assistant/config.json", source: "file" as const, config: structuredClone(state.config),
    }),
    configSet: (key, value) => verb("configSet", [key, value], () => {
      if (key === "chat.provider" || key === "chat.model") {
        state.config.chat = { provider: null, model: null, ...state.config.chat, [key === "chat.provider" ? "provider" : "model"]: value === "" ? null : value };
      } else if (key === "deadlineSeconds") state.config.deadlineSeconds = Number(value);
      else state.config.tiers[key === "tiers.triage" ? "triage" : "judgement"] = value;
      return ok;
    }),
    setToken: (token) => verb("setToken", [token], () => { state.status = { ...state.status, tokenSet: true }; return ok; }),
    setChat: (chatId, userIds) => verb("setChat", [chatId, userIds], () => {
      state.config.telegram = { ...state.config.telegram, chatId, allowedUserIds: userIds };
      state.status = { ...state.status, telegram: state.status.tokenSet ? "configured" : "not-configured" };
      return ok;
    }),
    setUsers: (userIds) => verb("setUsers", [userIds], () => { state.config.telegram = { ...state.config.telegram, allowedUserIds: userIds }; return ok; }),
    setTopic: (name) => verb("setTopic", [name], () => { state.config.telegram = { ...state.config.telegram, topicName: name }; return ok; }),
    rightsShow: () => verb("rightsShow", [], () => structuredClone(state.rights)),
    rightsSet: (text) => verb("rightsSet", [text], () => {
      const current = state.rights;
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
  return { api, state, calls, refuse, hold, count };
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
  // Loaded, re-read before the write (review F-175), read back after it.
  expect(cli.count("configShow")).toBe(3);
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
  expect(cli.calls.filter(([verb]) => verb === "configSet")).toEqual([
    ["configSet", "deadlineSeconds", "300"],
    ["configSet", "deadlineSeconds", "-3"],
    ["configSet", "deadlineSeconds", "600"],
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
    ["configSet", "tiers.triage", "standard"],
    ["configSet", "deadlineSeconds", "0"],
    ["configSet", "deadlineSeconds", "90"],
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
  const cli = fakeCli({ rights: rightsOk(1, {}) });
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
  expect(cli.calls.filter(([verb]) => verb === "setChat" || verb === "setTopic")).toEqual([["setChat", -1001234, [11, 12]], ["setTopic", "Ops"]]);
  expect(field("Chat id").value).toBe("-1001234");
  expect(field("Allowed user ids").value).toBe("11, 12");
  expect(field("Topic name").value).toBe("Ops");
  expect(button("Save Telegram").disabled).toBe(true);
  // Loaded, re-read before each chat id write (F-011: the refused attempt and the saved one), read back after the save.
  expect(cli.count("configShow")).toBe(4);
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
  expect(cli.calls.filter(([verb]) => verb === "setChat" || verb === "setTopic" || verb === "setUsers")).toEqual([["setChat", -100222, [11, 12]]]);
  expect(field("Topic name").value).toBe("Ops");
  expect(field("Allowed user ids").value).toBe("11, 12");
  expect(field("Chat id").value).toBe("-100222");
  expect(cli.state.config.telegram.topicName).toBe("Ops");
});

// ---- review r1 F-011: a write never overwrites another editor's change ----

test("F-011: rights changed elsewhere since the tab loaded are not overwritten; the conflict is shown and the editor reloads", async () => {
  const cli = fakeCli({ rights: rightsOk(4, { classes: { "project-write": "never" } }) });
  await mount(cli);
  await setValue("project-shell right", "never");
  // Another window (or the CLI) saves revision 5 after this tab loaded.
  cli.state.rights = rightsOk(5, { classes: { publish: "never" }, breaker: { consecutive: 9, flood: 99 }, revision: 5 });
  await click("Save rights");
  expect(cli.count("rightsSet")).toBe(0);
  const alert = host.querySelector('[data-rights-error][role="alert"]');
  expect(alert?.textContent).toContain("changed since this tab loaded");
  expect(alert?.textContent).toContain("revision 5");
  expect(text()).toContain("Revision 5");
  expect(field("publish right").value).toBe("never");
  expect(field("project-shell right").value).toBe("");

  await setValue("project-shell right", "never");
  await click("Save rights");
  expect(cli.count("rightsSet")).toBe(1);
  const sent = JSON.parse(cli.calls.find(([verb]) => verb === "rightsSet")![1] as string) as { classes: unknown; breaker: unknown };
  expect(sent.classes).toEqual({ publish: "never", "project-shell": "never" });
  expect(sent.breaker).toEqual({ consecutive: 9, flood: 99 });
});

test("F-011: a chat id save does not write back a user list another editor changed; the conflict is shown and the fields reload", async () => {
  const cli = fakeCli({ config: { ...defaultConfig(), telegram: { chatId: -100777, allowedUserIds: [11, 12], topicName: null } } });
  await mount(cli);
  await setValue("Chat id", "-100222");
  cli.state.config.telegram = { ...cli.state.config.telegram, allowedUserIds: [11] };
  await click("Save Telegram");
  expect(cli.count("setChat")).toBe(0);
  // A condition of the whole section is said at section level, not as an error of the Chat id field (review F-049).
  expect(sectionError("Telegram: the assistant's own bot")).toContain("changed elsewhere");
  expect(errorOf("Chat id")).toBe("");
  expect(field("Allowed user ids").value).toBe("11");
  expect(field("Chat id").value).toBe("-100777");

  await setValue("Chat id", "-100222");
  await click("Save Telegram");
  expect(cli.calls.filter(([verb]) => verb === "setChat")).toEqual([["setChat", -100222, [11]]]);
  expect(cli.state.config.telegram.allowedUserIds).toEqual([11]);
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
  expect(cli.calls.filter(([verb]) => verb === "configSet")).toEqual([["configSet", "chat.provider", "anthropic"], ["configSet", "chat.model", "sonnet"]]);
  expect(cli.state.config.chat).toEqual({ provider: "anthropic", model: "sonnet" });
  expect(field("Chat model").value).toBe("sonnet");
  expect(button("Save chat model").disabled).toBe(true);
  expect(text()).toContain("next session");
});

test("F-064: without a model list (the welcome screen) both are typed, a saved choice shows, and clearing it sends an empty value", async () => {
  const cli = fakeCli({ config: { ...defaultConfig(), chat: { provider: "ollama", model: "qwen" } } });
  await mount(cli);
  expect(field("Chat provider").value).toBe("ollama");
  expect(field("Chat model").value).toBe("qwen");
  await setValue("Chat model", "");
  await setValue("Chat provider", "");
  await click("Save chat model");
  expect(cli.calls.filter(([verb]) => verb === "configSet")).toEqual([["configSet", "chat.model", ""], ["configSet", "chat.provider", ""]]);
  expect(cli.state.config.chat).toEqual({ provider: null, model: null });
});

test("F-064: a refused chat model names the field and keeps the saved choice; a model without a provider is refused before anything runs", async () => {
  const cli = fakeCli({ config: { ...defaultConfig(), chat: { provider: "ollama", model: "qwen" } } });
  await mount(cli);
  cli.refuse("configSet", "Not saved: chat.model must be empty or a name of at most 200 characters with no spaces. config.json is unchanged.", "chat.model");
  await setValue("Chat model", "bad name");
  await click("Save chat model");
  expect(errorOf("Chat model")).toContain("chat.model");
  expect(text()).toContain("Saved: qwen");
  expect(cli.state.config.chat?.model).toBe("qwen");

  await setValue("Chat provider", "");
  await click("Save chat model");
  expect(errorOf("Chat model")).toContain("provider");
  // The pair is written as one (review r2 F-001): the unchanged provider went first, nothing ran for the second save.
  expect(cli.calls.filter(([verb]) => verb === "configSet")).toEqual([["configSet", "chat.provider", "ollama"], ["configSet", "chat.model", "bad name"]]);
});

// ---- review r2 F-001 / F-018: provider and model are one pair ----

test("R2 F-001: a chat model switched elsewhere since the tab loaded is not overwritten half; the conflict is shown and the pair reloads", async () => {
  const cli = fakeCli({ config: { ...defaultConfig(), chat: { provider: "anthropic", model: "opus" } } });
  await mount(cli, MODELS);
  // The assistant chat's own model switch writes the pair after the tab loaded.
  cli.state.config.chat = { provider: "ollama", model: "qwen" };
  await setValue("Chat model", "sonnet");
  await click("Save chat model");
  expect(cli.count("configSet")).toBe(0);
  expect(sectionError("Assistant chat model")).toContain("changed elsewhere");
  expect(sectionError("Assistant chat model")).toContain("Nothing was overwritten");
  expect(field("Chat provider").value).toBe("ollama");
  expect(field("Chat model").value).toBe("qwen");
  expect(cli.state.config.chat).toEqual({ provider: "ollama", model: "qwen" });

  // Chosen again on the reloaded pair, it saves both keys.
  await setValue("Chat provider", "anthropic");
  await setValue("Chat model", "sonnet");
  await click("Save chat model");
  expect(cli.calls.filter(([verb]) => verb === "configSet")).toEqual([["configSet", "chat.provider", "anthropic"], ["configSet", "chat.model", "sonnet"]]);
  expect(cli.state.config.chat).toEqual({ provider: "anthropic", model: "sonnet" });
  expect(errorOf("Chat provider")).toBe("");
  expect(sectionError("Assistant chat model")).toBe("");
});

test("R2 F-001: changing only the model writes the provider with it", async () => {
  const cli = fakeCli({ config: { ...defaultConfig(), chat: { provider: "anthropic", model: "opus" } } });
  await mount(cli, MODELS);
  await setValue("Chat model", "sonnet");
  await click("Save chat model");
  expect(cli.calls.filter(([verb]) => verb === "configSet")).toEqual([["configSet", "chat.provider", "anthropic"], ["configSet", "chat.model", "sonnet"]]);
  expect(cli.state.config.chat).toEqual({ provider: "anthropic", model: "sonnet" });
});

test("R2 F-018: a model refused after a new provider was saved puts the saved provider back, so no mixed pair stays", async () => {
  const cli = fakeCli({ config: { ...defaultConfig(), chat: { provider: "ollama", model: "qwen" } } });
  await mount(cli, MODELS);
  cli.refuse("configSet", "Not saved: chat.model is not known to anthropic. config.json is unchanged.", "chat.model");
  await setValue("Chat provider", "anthropic");
  await setValue("Chat model", "sonnet");
  await click("Save chat model");
  expect(cli.calls.filter(([verb]) => verb === "configSet")).toEqual([
    ["configSet", "chat.provider", "anthropic"],
    ["configSet", "chat.model", "sonnet"],
    ["configSet", "chat.provider", "ollama"],
  ]);
  expect(cli.state.config.chat).toEqual({ provider: "ollama", model: "qwen" });
  expect(errorOf("Chat model")).toContain("chat.model");
  expect(errorOf("Chat model")).toContain("ollama");
  // The refused choice stays for correction, beside what is saved.
  expect(field("Chat provider").value).toBe("anthropic");
  expect(text()).toContain("Saved: ollama");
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
  expect(cli.calls.filter(([verb]) => verb === "configSet")).toEqual([["configSet", "tiers.triage", "standard"]]);
  expect(cli.state.config.deadlineSeconds).toBe(600);
  // After the save the untouched field shows what keryx holds.
  expect(field("Deadline (seconds)").value).toBe("600");
});

test("F-175: a deadline changed elsewhere since the tab loaded is not overwritten; the conflict is said at section level and the section reloads", async () => {
  const cli = fakeCli();
  await mount(cli);
  cli.state.config.deadlineSeconds = 600;
  await setValue("Deadline (seconds)", "300");
  await click("Save model and timing");
  expect(cli.count("configSet")).toBe(0);
  expect(cli.state.config.deadlineSeconds).toBe(600);
  expect(sectionError("Model and timing")).toContain("changed elsewhere");
  expect(sectionError("Model and timing")).toContain("Nothing was overwritten");
  expect(errorOf("Deadline (seconds)")).toBe("");
  expect(field("Deadline (seconds)").value).toBe("600");

  // Chosen again over the reloaded value, it saves once.
  await setValue("Deadline (seconds)", "300");
  await click("Save model and timing");
  expect(cli.calls.filter(([verb]) => verb === "configSet")).toEqual([["configSet", "deadlineSeconds", "300"]]);
  expect(sectionError("Model and timing")).toBe("");
});

test("F-175: Model and timing writes nothing when the settings cannot be re-read, and says so at section level", async () => {
  const cli = fakeCli();
  await mount(cli);
  await setValue("Judgement tier", "light");
  cli.refuse("configShow", "config show failed");
  await click("Save model and timing");
  expect(cli.count("configSet")).toBe(0);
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

test("F-175 (W2-F1): a topic changed elsewhere since the tab loaded is not overwritten; the conflict is said at section level and the fields reload", async () => {
  const cli = fakeCli({ config: { ...defaultConfig(), telegram: { chatId: null, allowedUserIds: [], topicName: "Ops" } } });
  await mount(cli);
  cli.state.config.telegram = { ...cli.state.config.telegram, topicName: "Desk" };
  await setValue("Topic name", "Team");
  await click("Save Telegram");
  expect(cli.count("setTopic")).toBe(0);
  expect(cli.state.config.telegram.topicName).toBe("Desk");
  expect(sectionError("Telegram: the assistant's own bot")).toContain("changed elsewhere");
  expect(errorOf("Topic name")).toBe("");
  expect(errorOf("Chat id")).toBe("");
  expect(field("Topic name").value).toBe("Desk");

  await setValue("Topic name", "Team");
  await click("Save Telegram");
  expect(cli.calls.filter(([verb]) => verb === "setTopic")).toEqual([["setTopic", "Team"]]);
});

// ---- review r2 F-049: the chat model's section-wide conditions are said at section level ----

test("R2 F-049: a chat model conflict and a failed re-read are section alerts, never an error of the Chat provider field", async () => {
  const cli = fakeCli({ config: { ...defaultConfig(), chat: { provider: "anthropic", model: "opus" } } });
  await mount(cli, MODELS);
  await setValue("Chat model", "sonnet");
  cli.refuse("configShow", "config show failed");
  await click("Save chat model");
  expect(cli.count("configSet")).toBe(0);
  expect(sectionError("Assistant chat model")).toContain("could not be re-read");
  expect(errorOf("Chat provider")).toBe("");
  expect(field("Chat provider").getAttribute("aria-invalid")).toBeNull();
  expect(field("Chat model").value).toBe("sonnet");

  cli.state.config.chat = { provider: "ollama", model: "qwen" };
  await click("Save chat model");
  expect(cli.count("configSet")).toBe(0);
  expect(sectionError("Assistant chat model")).toContain("changed elsewhere");
  expect(errorOf("Chat provider")).toBe("");
  expect(field("Chat provider").getAttribute("aria-invalid")).toBeNull();
});

// ---- review F-177: a rights reload never leaves the editor scoped to a project the file does not have ----

test("F-177: after the rights changed elsewhere reload, a scope the file no longer has goes back to All projects", async () => {
  const cli = fakeCli({ rights: rightsOk(4, {}) });
  await mount(cli);
  await setValue("Project path", "/tmp/p");
  await click("Add project");
  await setValue("read-only-tool right", "never");
  expect(field("Rights scope").value).toBe("/tmp/p");
  cli.state.rights = rightsOk(5, { classes: { publish: "never" }, revision: 5 });
  await click("Save rights");
  expect(cli.count("rightsSet")).toBe(0);
  expect(host.querySelector('[data-rights-error][role="alert"]')?.textContent).toContain("changed since this tab loaded");
  // Scoped to every project again: the Default row is back and there is no project to remove.
  expect(host.querySelector('[aria-label="Default right"]')).not.toBeNull();
  expect(Array.from(host.querySelectorAll("button")).some((b) => b.textContent?.trim() === "Remove project overrides")).toBe(false);
  expect(field("Rights scope").value).toBe("");
});
