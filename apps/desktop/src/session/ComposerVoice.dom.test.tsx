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
  expect(host.querySelector(".composer-voice")).toBeNull();
});

test("each voice button appears only for the part that works here", async () => {
  const speech = { enabled: false, speaking: false, onToggle: () => {}, onStop: () => {} };
  await act(() => root.render(createElement(Composer, props(createRef<Handle>(), { speech }))));
  expect(button("Read replies aloud")).not.toBeNull();
  expect(button("Dictate")).toBeNull();
});

test("the microphone button starts and ends a recording and waits for the transcript", async () => {
  let toggles = 0;
  const dictation = (state: "idle" | "recording" | "stopping") => ({ dictation: { state, onToggle: () => { toggles += 1; } } });
  const ref = createRef<Handle>();
  await act(() => root.render(createElement(Composer, props(ref, dictation("idle")))));
  await act(() => button("Dictate")!.click());
  expect(toggles).toBe(1);

  await act(() => root.render(createElement(Composer, props(ref, dictation("recording")))));
  expect(button("Stop dictation")!.getAttribute("aria-pressed")).toBe("true");
  await act(() => button("Stop dictation")!.click());
  expect(toggles).toBe(2);

  await act(() => root.render(createElement(Composer, props(ref, dictation("stopping")))));
  expect(button("Dictate")!.disabled).toBe(true);
});

test("dictation is off while a message cannot be written", async () => {
  const voice = { dictation: { state: "idle" as const, onToggle: () => {} } };
  await act(() => root.render(createElement(Composer, props(createRef<Handle>(), voice, "Starting keryx…"))));
  expect(button("Dictate")!.disabled).toBe(true);
});

test("the speaker button toggles reading aloud, and silences a reply being read", async () => {
  const calls: string[] = [];
  const speech = (enabled: boolean, speaking: boolean) => ({ speech: { enabled, speaking, onToggle: () => { calls.push("toggle"); }, onStop: () => { calls.push("stop"); } } });
  const ref = createRef<Handle>();
  await act(() => root.render(createElement(Composer, props(ref, speech(true, false)))));
  expect(button("Read replies aloud")!.getAttribute("aria-pressed")).toBe("true");
  await act(() => button("Read replies aloud")!.click());

  await act(() => root.render(createElement(Composer, props(ref, speech(true, true)))));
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
