// The rights editor's own screen tests (flow 542, T9): the project picker, the labels, the dirty rule, an unusable file.
import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../../test/dom";
import type { AssistantCliOutput, AssistantRightsView } from "../../platform/assistant";
import type { AssistantSettingsApi } from "./api";

let root: Root;
let host: HTMLElement;
let React: typeof import("react");
let RightsEditor: typeof import("./RightsEditor").RightsEditor;

beforeAll(async () => {
  registerDom();
  React = await import("react");
  RightsEditor = (await import("./RightsEditor")).RightsEditor;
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

const FLOOR = ["agent-launch-unbounded", "publish", "destructive", "escalated-by-permission-layer", "self-request", "unknown"];

function rightsOk(revision: number | null, rights: Record<string, unknown> = {}): AssistantRightsView {
  return {
    schemaVersion: 1, outcome: "ok", path: "/data/assistant/rights.json", source: revision === null ? "defaults" : "file",
    revision, rightsVersion: 7, floorClasses: FLOOR,
    rights: { default: "suggest-only", classes: {}, projects: {}, ...rights } as Extract<AssistantRightsView, { outcome: "ok" }>["rights"],
  };
}

function fake(view: AssistantRightsView) {
  const sets: Array<{ document: string; expected: number | undefined }> = [];
  const ok: AssistantCliOutput = { ok: true, exitCode: 0, stdout: "", stderr: "" };
  const api = {
    rightsShow: async () => structuredClone(view),
    rightsSet: async (document: string, expected?: number) => { sets.push({ document, expected }); return ok; },
  } as unknown as AssistantSettingsApi;
  return { api, sets };
}

async function settle() {
  for (let i = 0; i < 10; i += 1) await React.act(async () => { await Promise.resolve(); });
}
async function mount(api: AssistantSettingsApi, props: { desktopProjects?: import("./RightsEditor").KnownProjects; keryxProjects?: import("./RightsEditor").KnownProjects } = {}) {
  await React.act(async () => { root.render(<RightsEditor api={api} desktopProjects={[]} keryxProjects={[]} {...props} />); });
  await settle();
}
const button = (label: string) => {
  const found = Array.from(host.querySelectorAll("button")).find((b) => b.textContent?.trim() === label);
  if (!found) throw new Error(`no button "${label}"`);
  return found;
};
/** The control a visible label names: a wrapping label with .field-label, a label[for], or aria-labelledby. */
function field(label: string): HTMLInputElement | HTMLSelectElement {
  const wrapped = Array.from(host.querySelectorAll("label")).find((l) => l.querySelector(".field-label")?.textContent === label);
  const forLabel = Array.from(host.querySelectorAll("label[for]")).find((l) => l.textContent === label);
  const control = wrapped?.querySelector<HTMLInputElement | HTMLSelectElement>("input, select")
    ?? (forLabel ? host.querySelector<HTMLInputElement | HTMLSelectElement>(`#${CSS.escape(forLabel.getAttribute("for")!)}`) : null)
    ?? host.querySelector<HTMLInputElement | HTMLSelectElement>(`[aria-label="${label}"]`);
  if (!control) throw new Error(`no field "${label}"`);
  return control;
}
async function choose(label: string, value: string) {
  const control = field(label);
  await React.act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(control, value);
    control.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function click(label: string) {
  await React.act(async () => { button(label).click(); });
  await settle();
}
const options = (select: HTMLSelectElement) => Array.from(select.options).map((o) => o.value);

// ---- r1 F-003: a per-project override is picked from known projects, never typed ----

test("F-003: a project is picked from the projects Desktop and keryx know, there is no free-text path field", async () => {
  const cli = fake(rightsOk(1));
  await mount(cli.api, { desktopProjects: ["/work/app", "/work/other"], keryxProjects: ["/work/other", "/srv/svc"] });
  const picker = field("Project path");
  expect(picker.tagName).toBe("SELECT");
  expect(host.querySelector('input[type="text"], input:not([type])')).toBeNull();
  expect(options(picker as HTMLSelectElement)).toEqual(["", "/srv/svc", "/work/app", "/work/other"]);
  expect(button("Add project").disabled).toBe(true);

  await choose("Project path", "/work/app");
  await click("Add project");
  expect((field("Rights scope") as HTMLSelectElement).value).toBe("/work/app");
  // The added project leaves the picker.
  expect(options(field("Project path") as HTMLSelectElement)).toEqual(["", "/srv/svc", "/work/other"]);
  await choose("read-only-tool right", "answer");
  await click("Save rights");
  expect(JSON.parse(cli.sets[0]!.document).projects).toEqual({ "/work/app": { "read-only-tool": "answer" } });
});

test("F-003: an existing override for a path no one knows is marked unknown and can be removed", async () => {
  const cli = fake(rightsOk(3, { projects: { "/work/app": { publish: "never" }, "/gone/project": { "project-shell": "never" } } }));
  await mount(cli.api, { desktopProjects: ["/work/app"] });
  const labels = Array.from((field("Rights scope") as HTMLSelectElement).options).map((o) => o.textContent);
  expect(labels).toContain("/work/app");
  expect(labels).toContain("/gone/project (unknown project)");

  await choose("Rights scope", "/gone/project");
  expect(host.textContent).toContain("unknown project");
  await click("Remove project overrides");
  expect(options(field("Rights scope") as HTMLSelectElement)).toEqual(["", "/work/app"]);
  await click("Save rights");
  expect(JSON.parse(cli.sets[0]!.document).projects).toEqual({ "/work/app": { publish: "never" } });
});

// ---- r1 F-028 / F-029: visible labels ----

test("F-028: the project picker has a visible label and a hint", async () => {
  await mount(fake(rightsOk(1)).api, { desktopProjects: ["/work/app"] });
  // Whichever way SettingsField ties a label to its control (wrapping it, or `for`), the visible text names the picker.
  const control = field("Project path");
  const label = Array.from(host.querySelectorAll("label")).find((l) => l.querySelector(".field-label")?.textContent === "Project path" || l.textContent === "Project path");
  expect(label).not.toBeUndefined();
  expect(label!.contains(control) || label!.getAttribute("for") === control.id).toBe(true);
  expect(host.querySelector(".field-hint")?.textContent ?? "").toContain("knows");
});

test("F-029: the scope select is named by the visible text, and both say the same words", async () => {
  await mount(fake(rightsOk(1)).api);
  const select = host.querySelector<HTMLSelectElement>("select.select-compact")!;
  const ids = select.getAttribute("aria-labelledby");
  const labelEl = ids ? document.getElementById(ids) : host.querySelector(`label[for="${select.id}"]`);
  expect(labelEl?.textContent).toBe("Rights scope");
  expect(select.getAttribute("aria-label")).toBeNull();
});

// ---- r1 F-073 / F-074: the dirty rule ----

test("F-073: adding a project that has no override yet is not a change to save", async () => {
  await mount(fake(rightsOk(1)).api, { desktopProjects: ["/work/app"] });
  expect(button("Save rights").disabled).toBe(true);
  await choose("Project path", "/work/app");
  await click("Add project");
  expect(button("Save rights").disabled).toBe(true);
  await choose("read-only-tool right", "never");
  expect(button("Save rights").disabled).toBe(false);
  await choose("read-only-tool right", "");
  expect(button("Save rights").disabled).toBe(true);
});

test("F-074: an unusable rights file leaves Save on, so the defaults can replace it", async () => {
  const view: AssistantRightsView = { schemaVersion: 1, outcome: "writable", path: "/data/assistant/rights.json", detail: "rights.json has a write bit set" };
  const cli = fake(view);
  await mount(cli.api);
  expect(host.textContent).toContain("Saving here replaces it");
  expect(button("Save rights").disabled).toBe(false);
  await click("Save rights");
  expect(cli.sets).toHaveLength(1);
  expect(cli.sets[0]!.expected).toBeUndefined();
  expect(JSON.parse(cli.sets[0]!.document)).toMatchObject({ version: 1, default: "suggest-only", classes: {}, projects: {} });
});

// ---- review 2026-12-16 UX-101: "unknown" only from lists that were read ----

test("UX-101: while Desktop's list loads no project is called unknown, and the empty picker says it is loading", async () => {
  await mount(fake(rightsOk(1, { projects: { "/work/app": { publish: "never" } } })).api, { desktopProjects: "loading", keryxProjects: [] });
  const labels = Array.from((field("Rights scope") as HTMLSelectElement).options).map((o) => o.textContent);
  expect(labels).toEqual(["All projects", "/work/app"]);
  expect(Array.from((field("Project path") as HTMLSelectElement).options).map((o) => o.textContent)).toEqual(["Loading projects…"]);
});

test("UX-101: a list that failed to read is named instead of calling the project unknown", async () => {
  await mount(fake(rightsOk(1, { projects: { "/work/app": { publish: "never" } } })).api, { desktopProjects: [], keryxProjects: "failed" });
  await choose("Rights scope", "/work/app");
  expect(host.textContent).not.toContain("Neither Desktop nor keryx knows this project");
  expect(host.textContent).toContain("could not be checked: keryx's project list could not be read");
  // A list that was read and is empty leaves nothing to add, and says so by cause.
  expect(Array.from((field("Project path") as HTMLSelectElement).options).map((o) => o.textContent)).toEqual(["No project left to add"]);
});
