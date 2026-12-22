import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";

type Handle = import("./Composer").ComposerHandle;
type Voice = import("./Composer").ComposerVoice;

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let Composer: typeof import("./Composer").Composer;
let createElement: typeof import("react").createElement;
let createRef: typeof import("react").createRef;

beforeAll(async () => {
  registerDom();
  const React = await import("react");
  const client = await import("react-dom/client");
  act = React.act as unknown as typeof act;
  createElement = React.createElement;
  createRef = React.createRef;
  Composer = (await import("./Composer")).Composer;
  host = document.createElement("div");
  document.body.append(host);
  root = client.createRoot(host);
});

afterAll(async () => {
  await act(() => root.unmount());
  await unregisterDom();
});

function props(ref: import("react").Ref<Handle>, voice?: Voice, disabledReason: string | null = null) {
  return {
    ref,
    sessionId: "voice-session",
    busy: false,
    disabledReason,
    commands: [],
    modes: null,
    model: undefined,
    sendKey: "enter" as const,
    onSend: () => true,
    onStop: () => {},
    onMode: () => {},
    onModel: () => {},
    voice,
  };
}

const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

test("without voice there is no microphone and no speaker button", async () => {
  await act(() => root.render(createElement(Composer, props(createRef<Handle>()))));
  expect(button("Dictate")).toBeNull();
  expect(button("Read replies aloud")).toBeNull();
});

test("each voice button appears only for the part that works here", async () => {
  const speech = { enabled: false, speaking: false, onToggle: () => {}, onStop: () => {} };
  await act(() => root.render(createElement(Composer, props(createRef<Handle>(), { speech }))));
  expect(button("Read replies aloud")).not.toBeNull();
  expect(button("Dictate")).toBeNull();
});

const statusLine = () => host.querySelector(".composer-voice-status")?.textContent ?? null;

test("the microphone button starts a dictation, shows what the recording is doing, and ends it", async () => {
  let toggles = 0;
  type State = NonNullable<Voice["dictation"]>["state"];
  const dictation = (state: State, seconds = 0) => ({ dictation: { state, seconds, onToggle: () => { toggles += 1; } } });
  const ref = createRef<Handle>();
  await act(() => root.render(createElement(Composer, props(ref, dictation("idle")))));
  expect(statusLine()).toBeNull();
  await act(() => button("Dictate")!.click());
  expect(toggles).toBe(1);

  await act(() => root.render(createElement(Composer, props(ref, dictation("preparing")))));
  expect(statusLine()).toBe("Preparing the microphone…");
  expect(button("Stop dictation")!.getAttribute("aria-pressed")).toBe("true");

  await act(() => root.render(createElement(Composer, props(ref, dictation("listening", 67)))));
  expect(statusLine()).toContain("Listening 1:07");
  expect(host.querySelector(".voice-dot")).not.toBeNull();
  expect(button("Stop dictation")!.dataset["tone"]).toBe("danger");
  await act(() => button("Stop dictation")!.click());
  expect(toggles).toBe(2);

  await act(() => root.render(createElement(Composer, props(ref, dictation("transcribing")))));
  expect(statusLine()).toContain("Writing down what you said");
  expect(host.querySelector(".voice-dot")).toBeNull();
  expect(button("Stop dictation")!.disabled).toBe(false);

  await act(() => root.render(createElement(Composer, props(ref, dictation("stopping")))));
  expect(statusLine()).toBe("Finishing…");
  expect(button("Stop dictation")!.disabled).toBe(true);
});

test("a dictation cannot start while a message cannot be written, but a running one can still be ended", async () => {
  const voice = (state: "idle" | "listening") => ({ dictation: { state, seconds: 0, onToggle: () => {} } });
  await act(() => root.render(createElement(Composer, props(createRef<Handle>(), voice("idle"), "Starting keryx…"))));
  expect(button("Dictate")!.disabled).toBe(true);
  await act(() => root.render(createElement(Composer, props(createRef<Handle>(), voice("listening"), "Starting keryx…"))));
  expect(button("Stop dictation")!.disabled).toBe(false);
});

test("the speaker button toggles reading aloud, and silences a reply being read", async () => {
  const calls: string[] = [];
  const speech = (enabled: boolean, speaking: boolean) => ({ speech: { enabled, speaking, onToggle: () => { calls.push("toggle"); }, onStop: () => { calls.push("stop"); } } });
  const ref = createRef<Handle>();
  await act(() => root.render(createElement(Composer, props(ref, speech(true, false)))));
  expect(button("Read replies aloud")!.getAttribute("aria-pressed")).toBe("true");
  await act(() => button("Read replies aloud")!.click());

  expect(statusLine()).toBeNull();

  await act(() => root.render(createElement(Composer, props(ref, speech(true, true)))));
  expect(statusLine()).toContain("Reading aloud");

  await act(() => root.render(createElement(Composer, props(ref, { speech: { ...speech(true, true).speech, preparing: true } }))));
  expect(statusLine()).toContain("Preparing a spoken recap");
  await act(() => button("Stop reading aloud")!.click());
  expect(calls).toEqual(["toggle", "stop"]);
});

test("dictated text is added to the end of what is already typed", async () => {
  const ref = createRef<Handle>();
  await act(() => root.render(createElement(Composer, props(ref))));
  await act(() => ref.current!.setText("Please"));
  await act(() => ref.current!.insertText(" open the settings "));
  expect(host.querySelector("textarea")!.value).toBe("Please open the settings");
});
