import { savingDone, waitFor } from "./testWait";
import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";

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

function props(sessionId: string | null, ref: import("react").Ref<import("./Composer").ComposerHandle>) {
  return {
    ref,
    sessionId,
    busy: false,
    disabledReason: null,
    commands: [],
    modes: null,
    model: undefined,
    sendKey: "enter" as const,
    onSend: () => true,
    onStop: () => {},
    onMode: () => {},
    onModel: () => {},
  };
}

test("a prefill made with no session is still in the textarea once the session appears", async () => {
  const ref = createRef<import("./Composer").ComposerHandle>();
  await act(() => root.render(createElement(Composer, props(null, ref))));
  await act(async () => ref.current!.setText("from flows"));
  expect(host.querySelector("textarea")!.value).toBe("from flows");

  await act(() => root.render(createElement(Composer, props("A", ref))));
  expect(host.querySelector("textarea")!.value).toBe("from flows");
});

test("an unbound prefill does not turn into a saved session's draft after reopening", async () => {
  await act(() => root.render(null));
  const ref = createRef<import("./Composer").ComposerHandle>();
  const projectIdentity = "/dev/unbound-draft-fixture";
  await act(() => root.render(createElement(Composer, { ...props(null, ref), projectIdentity })));
  await act(() => ref.current!.setText("Before a session exists"));
  expect(host.querySelector("textarea")?.value).toBe("Before a session exists");
  await act(() => root.render(null));
  await act(() => root.render(createElement(Composer, { ...props("saved-session", ref), projectIdentity })));
  expect(host.querySelector("textarea")?.value).toBe("");
});

test("a handoff prefills its target while the previous session is still rendered", async () => {
  const ref = createRef<import("./Composer").ComposerHandle>();
  await act(() => root.render(createElement(Composer, props("previous", ref))));
  await act(() => ref.current!.setText("existing draft"));

  await act(() => ref.current!.setText("work for target", "target"));
  expect(host.querySelector("textarea")!.value).toBe("existing draft");

  await act(() => root.render(createElement(Composer, props("target", ref))));
  expect(host.querySelector("textarea")!.value).toBe("work for target");
});

// ---- height -----------------------------------------------------------------------------------------
// Regression: on the empty session screen the box was half the window tall. Its height was measured only when
// the text changed, and a narrow moment (a side panel opening) wraps the placeholder into many lines; that
// height then stayed after the column widened again.

function withScrollHeight(el: HTMLTextAreaElement, h: number) {
  Object.defineProperty(el, "scrollHeight", { configurable: true, get: () => h });
}

test("an empty box stays at its CSS minimum even when the wrapped placeholder is tall", async () => {
  const { fitComposerHeight } = await import("./Composer");
  const el = document.createElement("textarea");
  el.style.height = "260px";
  withScrollHeight(el, 400);
  fitComposerHeight(el);
  expect(el.style.height).toBe("");
});

test("the box grows with its text and stops at the maximum", async () => {
  const { fitComposerHeight, COMPOSER_MAX_PX } = await import("./Composer");
  const el = document.createElement("textarea");
  el.value = "two\nlines";
  withScrollHeight(el, 72);
  fitComposerHeight(el);
  expect(el.style.height).toBe("72px");
  withScrollHeight(el, 900);
  fitComposerHeight(el);
  expect(el.style.height).toBe(`${COMPOSER_MAX_PX}px`);
});

test("the composer renders one row and sets no height while empty", async () => {
  await act(() => root.render(createElement(Composer, props("H", createRef()))));
  const area = host.querySelector("textarea")!;
  expect(area.getAttribute("rows")).toBe("1");
  expect(area.style.height).toBe("");
});

test("the dock and box carry no growing or fixed-height rule; the textarea is capped and does not stretch", async () => {
  const css = ((await import("../styles.css", { with: { type: "text" } })) as unknown as { default: string }).default;
  const { COMPOSER_MAX_PX } = await import("./Composer");
  const rule = (sel: string) => css.split("\n").find((l: string) => l.startsWith(`${sel} {`)) ?? "";
  for (const sel of [".composer-dock", ".composer"]) {
    const r = rule(sel) || css.slice(css.indexOf(`${sel} {`), css.indexOf("}", css.indexOf(`${sel} {`)));
    expect(r).not.toBe("");
    expect(r).not.toMatch(/flex:\s*1|flex-grow|(^|[\s;{])height:|min-height|align-self:\s*stretch/);
  }
  expect(rule(".composer-dock")).toContain("flex: none");
  const ta = css.slice(css.indexOf(".composer textarea {"), css.indexOf("}", css.indexOf(".composer textarea {")));
  expect(ta).toContain(`max-height: ${COMPOSER_MAX_PX}px`);
  expect(ta).toContain("resize: none");
  expect(ta).not.toMatch(/flex:|[\s;{]height:/);
});

test("the chip row never overflows: chips shrink and truncate, the hint drops first, the row wraps, send stays right", async () => {
  const css = ((await import("../styles.css", { with: { type: "text" } })) as unknown as { default: string }).default;
  const rule = (sel: string) => css.slice(css.indexOf(`${sel} {`), css.indexOf("}", css.indexOf(`${sel} {`)));
  expect(rule(".composer")).toContain("container-type: inline-size");
  expect(rule(".composer-bar")).toContain("flex-wrap: wrap");
  expect(rule(".composer-bar")).toContain("min-width: 0");
  expect(rule(".chip-btn")).toMatch(/min-width:\s*0/);
  expect(rule(".chip-btn")).toMatch(/flex:\s*0 1 auto/);
  expect(rule(".chip-model")).toMatch(/min-width:\s*0/);
  expect(rule(".send-btn")).toContain("margin-left: auto");
  expect(css).toMatch(/@container composer \(max-width: \d+px\) \{ \.composer-hint \{ display: none; \} \}/);
  // the shared .truncate class gives the ellipsis
  const comp = ((await import("../styles/components.css", { with: { type: "text" } })) as unknown as { default: string }).default;
  // the send button's own box comes from the shared round button: it never shrinks and has no padding to outgrow
  const round = comp.slice(comp.indexOf(".round-btn {"), comp.indexOf("}", comp.indexOf(".round-btn {")));
  expect(round).toContain("flex: none");
  expect(round).toMatch(/padding:\s*0/);
  expect(comp).toMatch(/\.truncate \{[^}]*text-overflow: ellipsis/);
});

test("the send keys are the Send button's tooltip, and the row keeps its text for the reason sending is off", async () => {
  await act(() => root.render(null));
  const ref = createRef<import("./Composer").ComposerHandle>();
  await act(() => root.render(createElement(Composer, props("hint", ref))));
  const send = () => host.querySelector<HTMLButtonElement>('button[aria-label="Send"]')!;
  expect(host.querySelector(".composer-hint")).toBeNull();
  expect(send().title).toBe("Send · Return to send · Shift+Return for a new line");
  await act(() => root.render(createElement(Composer, { ...props("hint", ref), sendKey: "mod-enter" as const })));
  expect(send().title).toMatch(/^Send · .+Return to send$/);
  expect(host.querySelector(".composer-hint")).toBeNull();
  await act(() => ref.current!.setText("typed before the session closed"));
  await act(() => root.render(createElement(Composer, { ...props("hint", ref), disabledReason: "This session is closed." })));
  expect(host.querySelector(".composer-hint")?.textContent).toBe("This session is closed.");
  // The reason stands in for the spacer and has no width of its own, so it cannot push the send button down a line.
  expect(host.querySelector(".composer-bar .grow")).toBeNull();
  const css = ((await import("../styles.css", { with: { type: "text" } })) as unknown as { default: string }).default;
  expect(css.slice(css.indexOf(".composer-hint {"), css.indexOf("}", css.indexOf(".composer-hint {")))).toMatch(/flex:\s*1 1 0/);
  await act(() => root.render(null));
});

test("a long provider or model label carries its full text in the title and truncates", async () => {
  await act(() => root.render(createElement(Composer, props("H", createRef()))));
  const labels = Array.from(host.querySelectorAll<HTMLElement>(".chip-btn .truncate"));
  for (const l of labels) expect(l.getAttribute("title")).toBe(l.textContent);
});

// ---- provider accounts (flow 542) ---------------------------------------------------------------------

test("an account's models show its name on the provider chip and in the menu; the value stays the account id", async () => {
  await act(() => root.render(null));
  const calls: string[] = [];
  const opt = (provider: string, model: string, description = provider) => ({ value: `${provider}/${model}`, name: model, description });
  const model = {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: "deepseek-2/deepseek-chat",
    options: [opt("deepseek", "deepseek-chat"), opt("deepseek-2", "deepseek-chat", "Work"), opt("deepseek-2", "deepseek-reasoner", "Work")],
  } as unknown as import("../acp/types").ConfigOption;
  await act(() => root.render(createElement(Composer, {
    ...props("accounts", createRef()),
    model,
    onModel: (id: string, value: string) => void calls.push(`${id}=${value}`),
    onProviders: () => void calls.push("providers"),
  })));
  const chip = host.querySelector<HTMLElement>('button[aria-label="Provider"]')!;
  expect(chip.textContent).toContain("Work");
  expect(chip.querySelector(".chip-model")?.getAttribute("title")).toBe("Work");
  const items = () => Array.from(document.querySelectorAll<HTMLElement>('[role^="menuitem"]'));
  await act(async () => chip.click());
  expect(items().map((e) => (e.textContent ?? "").trim())).toEqual(["deepseek", "Work", "Add or manage providers…"]);
  // TST-R4-W3-F-001: the check follows the provider id, not the label: only the active account's row is checked.
  const checked = () => items().filter((e) => e.getAttribute("aria-checked") === "true").map((e) => (e.textContent ?? "").trim());
  expect(checked()).toEqual(["Work"]);
  await act(async () => items().find((e) => e.textContent?.trim() === "deepseek")!.click());
  expect(calls).toEqual(["model=deepseek/deepseek-chat"]);
  // The model menu holds the account's own models, found by the account id.
  await act(async () => host.querySelector<HTMLElement>('button[title="Model for this session"]')!.click());
  expect(items().map((e) => e.textContent ?? "").filter((t) => t.includes("deepseek-"))).toHaveLength(2);

  // A renamed first account (value keeps the type id, description is its name) is the checked row too,
  // and two accounts sharing a label are told apart by id.
  await act(() => root.render(createElement(Composer, {
    ...props("accounts-first", createRef()),
    model: {
      ...model,
      currentValue: "deepseek/deepseek-chat",
      options: [opt("deepseek", "deepseek-chat", "Main"), opt("deepseek-2", "deepseek-chat", "Main")],
    } as unknown as import("../acp/types").ConfigOption,
    onModel: () => {},
    onProviders: () => {},
  })));
  const chip2 = host.querySelector<HTMLElement>('button[aria-label="Provider"]')!;
  expect(chip2.textContent).toContain("Main");
  await act(async () => chip2.click());
  const rows = items().filter((e) => e.getAttribute("role") === "menuitemradio");
  expect(rows.map((e) => e.getAttribute("aria-checked"))).toEqual(["true", "false"]);
  await act(() => root.render(null));
});

// ---- reasoning effort (ACP category thought_level) ---------------------------------------------------

const MODEL_OPTION = {
  id: "model",
  name: "Model",
  category: "model",
  type: "select",
  currentValue: "anthropic/claude-opus-4-6",
  options: [{ value: "anthropic/claude-opus-4-6", name: "claude-opus-4-6", description: "anthropic" }],
} as unknown as import("../acp/types").ConfigOption;

const THOUGHT_LEVEL = {
  id: "thought_level",
  name: "Reasoning",
  category: "thought_level",
  type: "select",
  currentValue: "high",
  options: [
    { value: "off", name: "Off" },
    { value: "low", name: "Low" },
    { value: "medium", name: "Medium" },
    { value: "high", name: "High" },
    { value: "max", name: "Max" },
  ],
} as unknown as import("../acp/types").ConfigOption;

const reasoningChip = () => host.querySelector<HTMLElement>('button[aria-label^="Reasoning effort"]');

test("the reasoning selector lists only the levels the model offers, checks the current one and sends a pick by the option id", async () => {
  await act(() => root.render(null));
  const calls: string[] = [];
  await act(() => root.render(createElement(Composer, {
    ...props("reasoning", createRef()),
    model: MODEL_OPTION,
    thoughtLevel: THOUGHT_LEVEL,
    onModel: (id: string, value: string) => void calls.push(`${id}=${value}`),
  })));
  const chip = reasoningChip()!;
  expect(chip.textContent).toContain("High");
  // It sits next to the model chip, after it.
  const model = host.querySelector<HTMLElement>('button[title="Model for this session"]')!;
  expect(model.compareDocumentPosition(chip) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
  await act(async () => chip.click());
  const rows = () => Array.from(document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'));
  expect(rows().map((e) => (e.textContent ?? "").trim())).toEqual(["Off", "Low", "Medium", "High", "Max"]);
  expect(rows().filter((e) => e.getAttribute("aria-checked") === "true").map((e) => (e.textContent ?? "").trim())).toEqual(["High"]);
  await act(async () => rows().find((e) => e.textContent?.trim() === "Low")!.click());
  expect(calls).toEqual(["thought_level=low"]);
  await act(() => root.render(null));
});

test("picking the level already current sends nothing", async () => {
  const calls: string[] = [];
  await act(() => root.render(createElement(Composer, {
    ...props("reasoning-same", createRef()),
    model: MODEL_OPTION,
    thoughtLevel: THOUGHT_LEVEL,
    onModel: (id: string, value: string) => void calls.push(`${id}=${value}`),
  })));
  await act(async () => reasoningChip()!.click());
  const high = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitemradio"]')).find((e) => e.textContent?.trim() === "High")!;
  await act(async () => high.click());
  expect(calls).toEqual([]);
  await act(() => root.render(null));
});

test("no thought_level option, no reasoning selector; a disabled composer disables it", async () => {
  await act(() => root.render(createElement(Composer, { ...props("no-levels", createRef()), model: MODEL_OPTION })));
  expect(reasoningChip()).toBeNull();
  await act(() => root.render(createElement(Composer, {
    ...props("disabled", createRef()),
    model: MODEL_OPTION,
    thoughtLevel: THOUGHT_LEVEL,
    disabledReason: "keryx is not connected",
  })));
  expect(reasoningChip()?.hasAttribute("disabled")).toBe(true);
  await act(() => root.render(null));
});

// ---- attachments (page elements picked in the browser panel) -----------------------------------------

const SHOT = "data:image/png;base64,iVBORw0KGgo=";

async function pasteImages(count: number) {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  const files = Array.from({ length: count }, (_, i) => new File([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, i)], `shot${i}.png`, { type: "image/png" }));
  Object.defineProperty(event, "clipboardData", { value: { files, getData: () => "" } });
  await act(async () => { host.querySelector("textarea")?.dispatchEvent(event); });
  await waitFor(() => savingDone(host), act);
}

test("a rejected saveImage shows an alert and adds no chip", async () => {
  await act(() => root.render(null));
  await act(() => root.render(createElement(Composer, {
    ...props("REJ", createRef()),
    saveImage: async () => { throw new Error("disk full"); },
    loadImage: async () => SHOT,
  })));
  await pasteImages(1);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("disk full");
  expect(host.querySelector(".attach-chip")).toBeNull();
});

test("in a mixed batch the successful images are kept and the failure is reported", async () => {
  await act(() => root.render(null));
  let n = 0;
  await act(() => root.render(createElement(Composer, {
    ...props("MIX", createRef()),
    saveImage: async () => { n += 1; if (n === 2) throw new Error("disk full"); return `/tmp/keryx-chat-images-mix/ok${n}.png`; },
    loadImage: async () => SHOT,
  })));
  await pasteImages(3);
  expect(host.querySelectorAll(".attach-chip").length).toBe(2);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("disk full");
});

test("unmounting with an unsent attachment discards its saved copy", async () => {
  await act(() => root.render(null));
  const discarded: string[] = [];
  const path = "/tmp/keryx-chat-images-unm/a.png";
  await act(() => root.render(createElement(Composer, {
    ...props("UNM", createRef()),
    saveImage: async () => path,
    discardFile: async (p: string) => { discarded.push(p); },
    loadImage: async () => SHOT,
  })));
  await pasteImages(1);
  expect(host.querySelectorAll(".attach-chip").length).toBe(1);
  expect(discarded).toEqual([]);
  await act(() => root.render(null));
  expect(discarded).toEqual([path]);
});

test("closing the composer discards the background session's unsent attachment", async () => {
  await act(() => root.render(null));
  const discarded: string[] = [];
  const path = "/tmp/keryx-chat-images-sw/a.png";
  const base = { saveImage: async () => path, discardFile: async (p: string) => { discarded.push(p); }, loadImage: async () => SHOT };
  await act(() => root.render(createElement(Composer, { ...props("SW1", createRef()), ...base })));
  await pasteImages(1);
  await act(() => root.render(createElement(Composer, { ...props("SW2", createRef()), ...base })));
  expect(discarded).toEqual([]);
  await act(() => root.render(null));
  expect(discarded).toEqual([path]);
});

test("after a successful send, unmounting does not discard the sent attachment", async () => {
  await act(() => root.render(null));
  const discarded: string[] = [];
  const reported: string[][] = [];
  const path = "/tmp/keryx-chat-images-snt/a.png";
  await act(() => root.render(createElement(Composer, {
    ...props("SNT", createRef()),
    saveImage: async () => path,
    discardFile: async (p: string) => { discarded.push(p); },
    loadImage: async () => SHOT,
    onSend: () => true,
    onAttachmentsSent: (paths: readonly string[]) => { reported.push([...paths]); },
  })));
  await pasteImages(1);
  await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Send"]')?.click(); });
  expect(reported).toEqual([[path]]);
  expect(host.querySelector(".attach-chip")).toBeNull();
  await act(() => root.render(null));
  expect(discarded).toEqual([]);
});

test("switching A→B→A keeps each session's attachments independent", async () => {
  await act(() => root.render(null));
  const discarded: string[] = [];
  const path = "/tmp/keryx-chat-images-aba/a.png";
  const base = { saveImage: async () => path, discardFile: async (p: string) => { discarded.push(p); }, loadImage: async () => SHOT };
  await act(() => root.render(createElement(Composer, { ...props("ABA1", createRef()), ...base })));
  await pasteImages(1);
  expect(host.querySelectorAll(".attach-chip").length).toBe(1);
  await act(() => root.render(createElement(Composer, { ...props("ABA2", createRef()), ...base })));
  expect(host.querySelectorAll(".attach-chip").length).toBe(0);
  await act(() => root.render(createElement(Composer, { ...props("ABA1", createRef()), ...base })));
  expect(host.querySelectorAll(".attach-chip").length).toBe(1);
  expect(discarded).toEqual([]);
  await act(() => root.render(null));
});

test("reopening restores each session's text and line comments and names unavailable files and images", async () => {
  await act(() => root.render(null));
  const ref = createRef<import("./Composer").ComposerHandle>();
  const discarded: string[] = [];
  const sent: unknown[][] = [];
  const comment = { path: "src/fixture.ts", startLine: 5, endLine: 7, side: "old" as const, text: "Keep this branch" };
  const base = {
    projectIdentity: "/dev/draft-restart-fixture",
    saveImage: async () => "/tmp/keryx-draft/shot.png",
    saveFile: async () => "/tmp/keryx-draft/report.txt",
    discardFile: async (path: string) => { discarded.push(path); },
    loadImage: async () => SHOT,
    onSend: (...args: unknown[]) => { sent.push(args); return true; },
  };
  const open = (id: string, projectIdentity = base.projectIdentity) => act(() => root.render(createElement(Composer, {
    ...props(id, ref), ...base, projectIdentity,
  })));
  const message = () => host.querySelector("textarea")!;
  await open("restart-A");
  await act(() => { ref.current!.setText("Draft for A"); ref.current!.addLineComment(comment); });
  await pasteImages(1);
  const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  Object.defineProperty(input, "files", { value: [new File(["fixture"], "report.txt", { type: "text/plain" })] });
  await act(() => { input.dispatchEvent(new Event("change", { bubbles: true })); });
  await waitFor(() => savingDone(host), act);

  await open("restart-B");
  expect(message().value).toBe("");
  expect(host.querySelector(".attach-chip")).toBeNull();
  await act(() => ref.current!.setText("Draft for B"));
  await open("restart-A");
  expect(message().value).toBe("Draft for A");
  expect(host.querySelectorAll(".attach-chip").length).toBe(3);
  expect(discarded).toEqual([]);
  await act(() => root.render(null));
  expect(discarded.sort()).toEqual(["/tmp/keryx-draft/report.txt", "/tmp/keryx-draft/shot.png"]);

  await open("restart-A", "ssh:fixture:/dev/draft-restart-fixture");
  expect(message().value).toBe("");
  expect(host.querySelector(".attach-chip")).toBeNull();
  await act(() => root.render(null));

  await open("restart-B");
  expect(message().value).toBe("Draft for B");
  expect(host.querySelector(".attach-chip")).toBeNull();
  await open("restart-A");
  expect(message().value).toBe("Draft for A");
  expect(host.querySelector(".comment-chip")?.textContent).toContain("src/fixture.ts:5-7 Keep this branch");
  expect(host.querySelector(".composer-attachments")?.textContent).toContain("report.txt · unavailable");
  expect(host.querySelector(".composer-attachments")?.textContent).toContain("shot0.png · unavailable");
  expect(host.querySelector(".attach-chip img")).toBeNull();
  const send = () => host.querySelector<HTMLButtonElement>('[aria-label="Send"]')!;
  expect(send().disabled).toBe(true);
  await act(() => { message().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
  expect(sent).toEqual([]);
  for (const label of ["report.txt", "shot0.png"]) {
    await act(() => host.querySelector<HTMLButtonElement>(`[aria-label="Remove ${label}"]`)!.click());
  }
  await act(async () => send().click());
  expect(sent).toEqual([["Draft for A", [], [], [comment]]]);
  await act(() => root.render(null));
  await open("restart-A");
  expect(message().value).toBe("");
  expect(host.querySelector(".attach-chip")).toBeNull();
  await open("restart-B");
  expect(message().value).toBe("Draft for B");
  await act(() => root.render(null));
});

test("unmounting while onSend is still pending does not discard the files being sent", async () => {
  await act(() => root.render(null));
  const discarded: string[] = [];
  let release: (ok: boolean) => void = () => {};
  const path = "/tmp/keryx-chat-images-pnd/a.png";
  await act(() => root.render(createElement(Composer, {
    ...props("PND", createRef()),
    saveImage: async () => path,
    discardFile: async (p: string) => { discarded.push(p); },
    loadImage: async () => SHOT,
    onSend: () => new Promise<boolean>((resolve) => { release = resolve; }),
  })));
  await pasteImages(1);
  await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Send"]')?.click(); });
  await act(() => root.render(null));
  await act(async () => { release(true); });
  expect(discarded).toEqual([]);
});

test("a refused send keeps the files unsent, so unmounting discards them", async () => {
  await act(() => root.render(null));
  const discarded: string[] = [];
  const path = "/tmp/keryx-chat-images-ref/a.png";
  await act(() => root.render(createElement(Composer, {
    ...props("REF", createRef()),
    saveImage: async () => path,
    discardFile: async (p: string) => { discarded.push(p); },
    loadImage: async () => SHOT,
    onSend: () => false,
  })));
  await pasteImages(1);
  await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Send"]')?.click(); });
  expect(host.querySelectorAll(".attach-chip").length).toBe(1);
  await act(() => root.render(null));
  expect(discarded).toEqual([path]);
});

test("a send refused after switching sessions keeps the original draft until close", async () => {
  await act(() => root.render(null));
  const discarded: string[] = [];
  let release: (ok: boolean) => void = () => {};
  const path = "/tmp/keryx-chat-images-late/a.png";
  const base = {
    saveImage: async () => path,
    discardFile: async (p: string) => { discarded.push(p); },
    loadImage: async () => SHOT,
    onSend: () => new Promise<boolean>((resolve) => { release = resolve; }),
  };
  await act(() => root.render(createElement(Composer, { ...props("LATE1", createRef()), ...base })));
  await pasteImages(1);
  await act(async () => { host.querySelector<HTMLButtonElement>('[aria-label="Send"]')?.click(); });
  await act(() => root.render(createElement(Composer, { ...props("LATE2", createRef()), ...base })));
  expect(discarded).toEqual([]);
  await act(async () => { release(false); });
  expect(discarded).toEqual([]);
  await act(() => root.render(null));
  expect(discarded).toEqual([path]);
});

test("a save that finishes after the draft was dropped is discarded, not kept", async () => {
  await act(() => root.render(null));
  const discarded: string[] = [];
  let release: (path: string) => void = () => {};
  await act(() => root.render(createElement(Composer, {
    ...props("DROP", createRef()),
    saveImage: () => new Promise<string>((resolve) => { release = resolve; }),
    discardFile: async (p: string) => { discarded.push(p); },
    loadImage: async () => SHOT,
  })));
  const event = new Event("paste", { bubbles: true, cancelable: true });
  const file = new File([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)], "late.png", { type: "image/png" });
  Object.defineProperty(event, "clipboardData", { value: { files: [file], getData: () => "" } });
  await act(async () => { host.querySelector("textarea")?.dispatchEvent(event); });
  await new Promise((r) => setTimeout(r, 30));
  await act(() => root.render(null));
  await act(async () => { release("/tmp/keryx-chat-images-drop/late.png"); });
  await new Promise((r) => setTimeout(r, 20));
  expect(discarded).toEqual(["/tmp/keryx-chat-images-drop/late.png"]);
});

test("sending while attachments are still saving says so instead of doing nothing", async () => {
  await act(() => root.render(null));
  const ref = createRef<import("./Composer").ComposerHandle>();
  let release: (path: string) => void = () => {};
  await act(() => root.render(createElement(Composer, {
    ...props("WAIT", ref),
    saveImage: () => new Promise<string>((resolve) => { release = resolve; }),
    loadImage: async () => SHOT,
  })));
  await act(async () => ref.current!.setText("hello"));
  const event = new Event("paste", { bubbles: true, cancelable: true });
  const file = new File([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)], "slow.png", { type: "image/png" });
  Object.defineProperty(event, "clipboardData", { value: { files: [file], getData: () => "" } });
  await act(async () => { host.querySelector("textarea")?.dispatchEvent(event); });
  await new Promise((r) => setTimeout(r, 30));
  await act(async () => { host.querySelector("textarea")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true })); });
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("Wait for the attachments");
  await act(async () => { release("/tmp/keryx-chat-images-wait/slow.png"); });
  await waitFor(() => savingDone(host), act);
  await act(() => root.render(null));
});

test("four pasted images are saved one at a time and a busy refusal is retried", async () => {
  await act(() => root.render(null));
  let active = 0;
  let peak = 0;
  let calls = 0;
  await act(() => root.render(createElement(Composer, {
    ...props("FOUR", createRef()),
    saveImage: async () => {
      calls += 1;
      active += 1;
      peak = Math.max(peak, active);
      const mine = calls;
      try {
        await new Promise((resolve) => setTimeout(resolve, 1));
        if (mine === 2) throw "busy: Chat attachments are busy; try again"; // Tauri rejects with a bare string
        return `/tmp/keryx-chat-images-four/${mine}.png`;
      } finally {
        active -= 1;
      }
    },
    loadImage: async () => SHOT,
  })));
  await pasteImages(4);
  expect(host.querySelectorAll(".attach-chip").length).toBe(4);
  expect(peak).toBe(1);
  expect(host.querySelector('[role="alert"]')).toBeNull();
  await act(() => root.render(null));
});

test("pasting a screenshot saves it and sends an image-only draft", async () => {
  const saved: string[] = [];
  const sent: string[][] = [];
  const path = "/tmp/keryx-chat-images-123/photo.png";
  await act(() => root.render(createElement(Composer, {
    ...props("IMG", createRef()),
    saveImage: async (mime: string, data: string) => { saved.push(mime, data); return path; },
    loadImage: async () => "data:image/png;base64,iVBORw0KGgo=",
    onSend: (text: string, paths: readonly string[]) => { sent.push([text, ...paths]); return true; },
  })));
  const event = new Event("paste", { bubbles: true, cancelable: true });
  const file = new File([Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10)], "Clipboard.png", { type: "image/png" });
  Object.defineProperty(event, "clipboardData", { value: { files: [file], getData: () => "" } });
  await act(async () => { host.querySelector("textarea")?.dispatchEvent(event); });
  await waitFor(() => savingDone(host), act);
  expect(event.defaultPrevented).toBe(true);
  expect(saved).toEqual(["image/png", "iVBORw0KGgo="]);
  expect(host.querySelector(".attach-chip img")?.getAttribute("src")).toBe("data:image/png;base64,iVBORw0KGgo=");
  await act(() => host.querySelector<HTMLButtonElement>('[aria-label="Send"]')?.click());
  expect(sent).toEqual([["", path]]);
  expect(host.querySelector(".attach-chip img")).toBeNull();
});

test("attached elements show as removable chips and can be sent without text", async () => {
  const ref = createRef<import("./Composer").ComposerHandle>();
  const sent: string[] = [];
  const removed: number[] = [];
  const attachments = [{ key: 4, label: 'button "Save"', title: "#save" }];
  await act(() =>
    root.render(
      createElement(Composer, {
        ...props("ATT", ref),
        attachments,
        onRemoveAttachment: (k: number) => void removed.push(k),
        onSend: (t: string) => (sent.push(t), true),
      }),
    ),
  );
  const chip = host.querySelector(".attach-chip")!;
  expect(chip.textContent).toContain('button "Save"');
  const send = host.querySelector<HTMLButtonElement>(".send-btn")!;
  expect(send.disabled).toBe(false);
  await act(async () => send.click());
  expect(sent).toEqual([""]);
  await act(async () => chip.querySelector<HTMLButtonElement>("button")!.click());
  expect(removed).toEqual([4]);

  await act(() => root.render(createElement(Composer, { ...props("ATT", ref), attachments: [] })));
  expect(host.querySelector(".attach-chip")).toBeNull();
  expect(host.querySelector<HTMLButtonElement>(".send-btn")!.disabled).toBe(true);
});
