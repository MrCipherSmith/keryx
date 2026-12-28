import assert from "node:assert/strict";
import { registerDom, unregisterDom } from "./dom";

registerDom();
const { mockIPC, clearMocks } = await import("@tauri-apps/api/mocks");
const prefs = await import("../lib/prefs");

const asked: unknown[] = [];
let refuse = false;
mockIPC(async (cmd, args) => {
  if (cmd !== "plugin:app|set_app_theme") return null;
  asked.push((args as { theme: unknown }).theme);
  if (refuse) throw new Error("not allowed");
  return null;
});
const settled = () => new Promise(resolve => setTimeout(resolve, 5));

const stop = prefs.watchAppearance();
try {
  await settled();
  assert.deepEqual(asked, [null], "System leaves the app with the system's own theme");
  prefs.setPrefs({ theme: "dark" });
  prefs.setPrefs({ textSize: "large" });
  await settled();
  assert.deepEqual(asked, [null, "dark"], "only a change of theme reaches the app");

  const peer = JSON.stringify({ ...prefs.getPrefs(), theme: "light" });
  localStorage.setItem("keryx.prefs.v1", peer);
  window.dispatchEvent(new StorageEvent("storage", { key: "keryx.prefs.v1", newValue: peer }));
  await settled();
  assert.deepEqual(asked.slice(2), ["light"], "another window's choice is applied too");

  refuse = true;
  prefs.setPrefs({ theme: "dark" });
  await settled();
  assert.equal(document.documentElement.dataset.theme, "dark", "Keryx itself changes even if the app theme cannot");
  refuse = false;
  prefs.setPrefs({ textSize: "small" });
  await settled();
  assert.deepEqual(asked.slice(3), ["dark", "dark"], "a refused theme is asked again with the next change");
} finally {
  stop();
  clearMocks();
  await unregisterDom();
}
