import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";
import type { KeshaInstall } from "../platform/voice";
import type { VoiceIntegrationApi } from "./VoiceIntegration";

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let VoiceIntegration: typeof import("./VoiceIntegration").VoiceIntegration;
let createElement: typeof import("react").createElement;

beforeAll(async () => {
  registerDom();
  const React = await import("react");
  const client = await import("react-dom/client");
  act = React.act as unknown as typeof act;
  createElement = React.createElement;
  VoiceIntegration = (await import("./VoiceIntegration")).VoiceIntegration;
  host = document.createElement("div");
  document.body.append(host);
  root = client.createRoot(host);
});

afterAll(async () => {
  await act(() => root.unmount());
  await unregisterDom();
});

const NOTHING: KeshaInstall = {
  bun: true, cliVersion: null, engine: false, ttsLanguages: [], voices: [], vad: false, gigaam: null, cohere: null, hint: null,
  macosTooOld: false, dictationSupported: true, speechSupported: true, throughMirror: false,
};

/** A host whose installer changes what `status` answers, and whose steps end when the test says so. */
function fakeHost(initial: KeshaInstall, latest: string | null = null) {
  let state = initial;
  const calls: [string, string[]][] = [];
  let output: (line: string) => void = () => {};
  let finish: (error?: string) => void = () => {};
  let cancelled = 0;
  const api: VoiceIntegrationApi = {
    status: async () => state,
    install: (step, languages) => {
      calls.push([step, languages]);
      return new Promise<void>((resolve, reject) => {
        finish = (error) => (error ? reject(new Error(error)) : resolve());
      });
    },
    cancel: async () => { cancelled += 1; },
    onOutput: async (handler) => { output = handler; return () => {}; },
    latest: async () => latest,
  };
  return { api, calls, set: (next: KeshaInstall) => { state = next; }, say: (line: string) => output(line), finish: (error?: string) => finish(error), cancelled: () => cancelled };
}

const button = (label: string) => Array.from(host.querySelectorAll<HTMLButtonElement>("button")).filter((b) => b.textContent?.trim() === label);
const badges = () => Array.from(host.querySelectorAll(".badge")).map((b) => b.textContent);
const mount = async (api: VoiceIntegrationApi) => {
  await act(() => root.render(null));
  await act(async () => { root.render(createElement(VoiceIntegration, { api })); });
};

test("with nothing installed only the kesha command can be installed, and each later part waits for the one before", async () => {
  const h = fakeHost(NOTHING);
  await mount(h.api);
  expect(badges()).toEqual(["Not installed", "Not installed", "Not installed"]);
  // The command first; the models need it, and pause detection needs the engine.
  expect(button("Install")[0]!.disabled).toBe(false);
  expect(button("Download")[0]!.disabled).toBe(true);
  expect(button("Install")[1]!.disabled).toBe(true);
});

test("without Bun the command cannot be installed from here, and the help says what to do", async () => {
  await mount(fakeHost({ ...NOTHING, bun: false }).api);
  expect(button("Install")[0]!.disabled).toBe(true);
  expect(host.textContent).toContain("Needs Bun first");
});

test("a step shows the installer's output, can be cancelled, and the status is read again when it ends", async () => {
  const h = fakeHost({ ...NOTHING, cliVersion: "2.8.0" });
  const changed: string[] = [];
  const onChanged = () => changed.push("changed");
  window.addEventListener("keryx:voice-changed", onChanged);
  try {
    await mount(h.api);
    await act(async () => { button("Download")[0]!.click(); });
    // Both offered languages are chosen until the user says otherwise.
    expect(h.calls).toEqual([["models", ["en", "ru"]]]);
    await act(async () => { h.say("GET models/parakeet"); h.say("Engine binary  [████    ]  40%"); });
    expect(host.querySelector('[aria-label="Installer output"]')?.textContent).toBe("GET models/parakeet\nEngine binary  [████    ]  40%");
    // Nothing else can start while a step runs.
    expect(button("Check again")[0]!.disabled).toBe(true);
    await act(async () => { button("Cancel")[0]!.click(); });
    expect(h.cancelled()).toBe(1);

    h.set({ ...NOTHING, cliVersion: "2.8.0", engine: true, ttsLanguages: ["en", "ru"] });
    await act(async () => { h.finish(); });
    // The engine is there now, so its optional models are offered too; this one is too old to say about GigaAM.
    expect(badges()).toEqual(["Installed", "Installed", "Not installed", "Not installed", "Not installed"]);
    expect(host.textContent).toContain("Needs Kesha 2.11 or later");
    expect(host.querySelector('[aria-label="Installer output"]')).toBeNull();
    // The composer's voice buttons are told to look again.
    expect(changed).toEqual(["changed"]);
    // Pause detection is now the part that can be installed.
    expect(button("Install")[0]!.disabled).toBe(false);
  } finally {
    window.removeEventListener("keryx:voice-changed", onChanged);
  }
});

test("a failed step shows the installer's reason and leaves the part not installed", async () => {
  const h = fakeHost({ ...NOTHING, cliVersion: "2.8.0" });
  await mount(h.api);
  await act(async () => { button("Download")[0]!.click(); });
  await act(async () => { h.finish("The download was refused: this network inspects secure connections and Kesha does not trust its certificate."); });
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("inspects secure connections");
  expect(badges()[1]).toBe("Not installed");
  expect(button("Download")[0]!.disabled).toBe(false);
});

test("unticking a language leaves it out of the download", async () => {
  const h = fakeHost({ ...NOTHING, cliVersion: "2.8.0" });
  await mount(h.api);
  const russian = Array.from(host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'))[1]!;
  await act(async () => { russian.click(); });
  await act(async () => { button("Download")[0]!.click(); });
  expect(h.calls).toEqual([["models", ["en"]]]);
  await act(async () => { h.finish(); });
});

test("every Kesha language can be chosen, and voices already installed stay ticked", async () => {
  const h = fakeHost({ ...NOTHING, cliVersion: "2.8.0", engine: true, ttsLanguages: ["en", "ja"] });
  await mount(h.api);
  const boxes = () => Array.from(host.querySelectorAll<HTMLInputElement>('fieldset[aria-label="Voices to install"] input[type="checkbox"]'));
  expect(boxes().map((b) => b.parentElement?.textContent)).toEqual(["English", "Russian", "Spanish", "French", "Italian", "Portuguese", "Hindi", "Japanese", "Chinese"]);
  expect(boxes().filter((b) => b.checked).map((b) => b.parentElement?.textContent)).toEqual(["English", "Russian", "Japanese"]);
  expect(host.textContent).toContain("voices for: English, Japanese");
  // Russian is ticked but missing, so voices can be downloaded; add Spanish too.
  await act(async () => { boxes()[2]!.click(); });
  await act(async () => { button("Download voices")[0]!.click(); });
  expect(h.calls).toEqual([["models", ["en", "ru", "ja", "es"]]]);
  await act(async () => { h.finish(); });
});

test("with every ticked voice installed there is nothing to download", async () => {
  await mount(fakeHost({ ...NOTHING, cliVersion: "2.8.0", engine: true, ttsLanguages: ["en", "ru"] }).api);
  expect(button("Download voices")[0]!.disabled).toBe(true);
});

test("everything installed: no install buttons, and what works here is said", async () => {
  await mount(fakeHost({ ...NOTHING, cliVersion: "2.8.0", engine: true, ttsLanguages: ["en", "ru"], vad: true, gigaam: "installed", dictationSupported: false }).api);
  // Cohere runs on Apple Silicon only, so it is not offered here.
  expect(badges()).toEqual(["Installed", "Installed", "Installed", "Installed"]);
  expect(button("Install")).toEqual([]);
  expect(host.textContent).toContain("Dictation needs a Mac with Apple Silicon");
  expect(host.textContent).toContain("kesha 2.8.0");
});

test("a network whose certificate Kesha refused says the downloads go through the local mirror", async () => {
  await mount(fakeHost({ ...NOTHING, cliVersion: "2.8.0", throughMirror: true }).api);
  expect(host.textContent).toContain("downloads the models through a mirror on this Mac");
  await mount(fakeHost({ ...NOTHING, cliVersion: "2.8.0" }).api);
  expect(host.textContent).not.toContain("through a mirror");
});

test("a host without the installer says where voice is set up", async () => {
  const api: VoiceIntegrationApi = { status: () => Promise.reject(new Error("needs the Keryx app")), install: async () => {}, cancel: async () => {}, onOutput: async () => () => {} };
  await mount(api);
  expect(host.textContent).toContain("Voice is set up from the Keryx app");
  expect(host.querySelectorAll("button")).toHaveLength(0);
});

test("a newer kesha on npm is offered as one update of the command, the engine and the models", async () => {
  const h = fakeHost({ ...NOTHING, cliVersion: "2.8.0", engine: true, ttsLanguages: ["en", "ru"] }, "2.12.0");
  await mount(h.api);
  expect(host.textContent).toContain("kesha 2.12.0 is available");
  await act(async () => { button("Update to 2.12.0")[0]!.click(); });
  expect(h.calls).toEqual([["update", []]]);
  expect(host.textContent).toContain("Updating Kesha, then the engine");
  h.set({ ...NOTHING, cliVersion: "2.12.0", engine: true, ttsLanguages: ["en", "ru"], gigaam: "missing" });
  await act(async () => { h.finish(); });
  expect(button("Update to 2.12.0")).toEqual([]);
  expect(host.textContent).toContain("the newest release");
});

test("the same or an older release on npm offers no update", async () => {
  await mount(fakeHost({ ...NOTHING, cliVersion: "2.12.0" }, "2.12.0").api);
  expect(host.textContent).not.toContain("is available");
  await mount(fakeHost({ ...NOTHING, cliVersion: "2.13.0-beta.1" }, "2.12.0").api);
  expect(host.textContent).not.toContain("is available");
});

test("GigaAM is installed on its own once the engine can say about it", async () => {
  const h = fakeHost({ ...NOTHING, cliVersion: "2.12.0", engine: true, ttsLanguages: ["en"], vad: true, gigaam: "missing", cohere: "missing" });
  await mount(h.api);
  expect(host.textContent).toContain("Better Russian recognition (GigaAM)");
  // Pause detection is installed: the two Install buttons are GigaAM's and Cohere's.
  await act(async () => { button("Install")[0]!.click(); });
  expect(h.calls).toEqual([["gigaam", []]]);
  await act(async () => { h.finish(); });
  await act(async () => { button("Install")[1]!.click(); });
  expect(h.calls[1]).toEqual(["cohere", []]);
  await act(async () => { h.finish(); });
});

test("what kesha status says needs doing is shown, and an old macOS blocks every download", async () => {
  await mount(fakeHost({ ...NOTHING, cliVersion: "2.12.0", hint: "Run `kesha install` to download the engine and models." }).api);
  expect(host.textContent).toContain("Kesha says: Run `kesha install`");
  await mount(fakeHost({ ...NOTHING, cliVersion: "2.12.0", macosTooOld: true }).api);
  expect(host.textContent).toContain("needs macOS 15");
  expect(button("Download")[0]!.disabled).toBe(true);
});

test("the voices installed can be chosen for Russian and for other text, with the speed and the dictation pause", async () => {
  await mount(fakeHost({ ...NOTHING, cliVersion: "2.12.0", engine: true, ttsLanguages: ["en", "ru"], voices: ["en-am_michael", "ru-giga-f01", "ru-giga-m01"], vad: true, gigaam: "installed" }).api);
  const select = (label: string) => host.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
  expect(Array.from(select("Russian voice").options).map((o) => o.textContent)).toEqual(["Automatic", "GigaEdge, female", "GigaEdge, male"]);
  expect(Array.from(select("Voice for other languages").options).map((o) => o.value)).toEqual(["", "en-am_michael"]);
  const choose = async (label: string, value: string) => {
    const el = select(label);
    await act(async () => {
      el.value = value;
      el.dispatchEvent(new Event("change", { bubbles: true }));
    });
  };
  await choose("Russian voice", "ru-giga-f01");
  await choose("Speaking rate", "1.25");
  await choose("Dictation pause", "1500");
  const { getPrefs } = await import("../lib/prefs");
  expect(getPrefs().speechVoiceRu).toBe("ru-giga-f01");
  expect(getPrefs().speechRate).toBe(1.25);
  expect(getPrefs().dictationPauseMs).toBe(1500);
});
