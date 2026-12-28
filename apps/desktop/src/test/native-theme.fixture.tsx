import assert from "node:assert/strict";
import { registerDom, unregisterDom } from "./dom";

registerDom();
const { mockIPC, clearMocks } = await import("@tauri-apps/api/mocks");
const prefs = await import("../lib/prefs");
const { backend } = await import("../platform/backend");

const asked: unknown[] = [];
let refuse = false;
mockIPC(async (cmd, args) => {
  if (cmd !== "plugin:app|set_app_theme") return null;
  asked.push((args as { theme: unknown }).theme);
  if (refuse) throw new Error("not allowed");
  return null;
});
/** Waits for the calls, then for one more turn, in which a call too many would arrive. */
async function askedFor(expected: unknown[], why: string) {
  const end = Date.now() + 4000;
  while (asked.length < expected.length && Date.now() < end) await new Promise(resolve => setTimeout(resolve, 5));
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(asked, expected, why);
}

// `invoke` loads the backend at its first use, which takes a while on a slow machine. Loaded here, every call is made at once.
await backend();

const stop = prefs.watchAppearance();
try {
  await askedFor([null], "System leaves the app with the system's own theme");
  prefs.setPrefs({ theme: "dark" });
  prefs.setPrefs({ textSize: "large" });
  await askedFor([null, "dark"], "only a change of theme reaches the app");

  const peer = JSON.stringify({ ...prefs.getPrefs(), theme: "light" });
  localStorage.setItem("keryx.prefs.v1", peer);
  window.dispatchEvent(new StorageEvent("storage", { key: "keryx.prefs.v1", newValue: peer }));
  await askedFor([null, "dark", "light"], "another window's choice is applied too");

  refuse = true;
  prefs.setPrefs({ theme: "dark" });
  await askedFor([null, "dark", "light", "dark"], "a refused theme is asked for once");
  assert.equal(document.documentElement.dataset.theme, "dark", "Keryx itself changes even if the app theme cannot");
  refuse = false;
  prefs.setPrefs({ textSize: "small" });
  await askedFor([null, "dark", "light", "dark", "dark"], "a refused theme is asked again with the next change");
} finally {
  stop();
  clearMocks();
  await unregisterDom();
}
