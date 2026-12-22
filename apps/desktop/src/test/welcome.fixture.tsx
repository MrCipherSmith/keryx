import assert from "node:assert/strict";
import { registerDom, unregisterDom } from "./dom";

registerDom();
const { mockIPC, clearMocks } = await import("@tauri-apps/api/mocks");
mockIPC(command => {
  assert.equal(command, "settings_get");
  return { recentProjects: ["/shared", "/docs", "/bench", "/archive", "/scratch"] };
});
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { settingsGet } = await import("../platform/commands");
const { Welcome } = await import("../shell/Welcome");
const configs = await import("../shell/projectConfig");
const ssh = { host: "geekom", path: "/shared", name: "Shared", references: ["/ref"] };
const local = { path: "/shared", name: "Shared", references: [] };
configs.rememberProject(local);
configs.rememberProject(ssh);
const host = document.body.appendChild(document.createElement("div"));
const root = createRoot(host);
const opened: string[] = [];

async function render() {
  await act(async () => {
    root.render(<Welcome onAddProject={() => {}} onSettings={() => {}} modalOpen={false}
      saved={configs.projectConfigs()} onOpen={async path => { opened.push(path); }}
      onOpenConfigured={async project => { opened.push(configs.projectTarget(project)); }} />);
    await settingsGet();
  });
}
async function reload() {
  await act(() => root.render(null));
  await render();
}
function button(name: string) {
  const result = Array.from(host.querySelectorAll("button"))
    .find(element => (element.getAttribute("aria-label") ?? element.textContent?.trim()) === name);
  assert.ok(result, `Missing button: ${name}`);
  return result;
}
const click = async (name: string) => act(() => button(name).click());
const rows = () => Array.from(host.querySelectorAll<HTMLButtonElement>("ul .recent"));

try {
  await render();
  assert.equal(host.querySelectorAll("ul").length, 1);
  assert.equal(rows().length, 5);
  assert.match(rows()[0]!.textContent!, /SSH/);
  await act(() => rows()[0]!.click());
  assert.deepEqual(opened, ["ssh:geekom:/shared"]);

  await click("Show 1 more");
  assert.equal(rows().length, 6, "the legacy copy of /shared is deduplicated without conflating SSH and local");
  const disclosure = button("Recent projects");
  await click("Recent projects");
  assert.equal(disclosure.getAttribute("aria-expanded"), "false");
  assert.equal(host.querySelector("[id='recent-projects']")?.hasAttribute("hidden"), true);
  await reload();
  assert.equal(button("Recent projects").getAttribute("aria-expanded"), "false");
  await click("Recent projects");

  const remove = button("Remove geekom:/shared from recent projects");
  remove.focus();
  await click("Remove geekom:/shared from recent projects");
  assert.equal(document.activeElement, button("Remove /shared from recent projects"));
  await reload();
  assert.equal(rows().some(row => row.title === "geekom:/shared"), false);
  assert.equal(rows().some(row => row.title === "/shared"), true);

  await click("Clear list");
  await reload();
  assert.equal(rows().length, 0, "clear includes older entries outside the initial preview");
  assert.match(host.textContent!, /Projects you open appear here/);
  assert.deepEqual(configs.projectConfigs(), [ssh, local]);

  configs.showRecentProject(configs.projectTarget(ssh));
  await reload();
  assert.deepEqual(rows().map(row => row.title), ["geekom:/shared"]);

  // Flow 541: the welcome screen opens the assistant chat, with the Keryx mark; without a handler there is no entry.
  assert.equal(Array.from(host.querySelectorAll("button")).some(element => element.textContent?.trim() === "Assistant"), false);
  let assistantOpened = 0;
  await act(async () => {
    root.render(<Welcome onAddProject={() => {}} onSettings={() => {}} onAssistant={() => { assistantOpened += 1; }} modalOpen={false}
      saved={configs.projectConfigs()} onOpen={async () => {}} onOpenConfigured={async () => {}} />);
    await settingsGet();
  });
  assert.ok(button("Assistant").querySelector("img.inline-mark"), "the entry shows the Keryx mark");
  await click("Assistant");
  assert.equal(assistantOpened, 1);
} finally {
  await act(() => root.unmount());
  clearMocks();
  await unregisterDom();
}
