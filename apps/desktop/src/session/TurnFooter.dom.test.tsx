import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";
import type { TurnFooterProps } from "./TurnFooter";

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let TurnFooter: typeof import("./TurnFooter").TurnFooter;
let turnTokensText: typeof import("./TurnFooter").turnTokensText;
let createElement: typeof import("react").createElement;

beforeAll(async () => {
  registerDom();
  const React = await import("react");
  const client = await import("react-dom/client");
  act = React.act as unknown as typeof act;
  createElement = React.createElement;
  ({ TurnFooter, turnTokensText } = await import("./TurnFooter"));
  host = document.createElement("div");
  document.body.append(host);
  root = client.createRoot(host);
});

afterAll(async () => {
  await act(() => root.unmount());
  await unregisterDom();
});

const mount = async (props: TurnFooterProps) => {
  await act(async () => { root.render(createElement(TurnFooter, props)); });
};
const button = (label: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);

test("the tokens read in, out and cache; the cache is a part of the input, not added to it", () => {
  expect(turnTokensText({ inputTokens: 12_400, outputTokens: 1_180, cacheReadTokens: 10_000, cacheWriteTokens: 100, at: 0 })).toBe("12k in · 1.2k out · 10k cache");
  expect(turnTokensText({ inputTokens: 900, outputTokens: 40, at: 0 })).toBe("900 in · 40 out");
});

test("a finished turn offers copy and the recap, and shows its tokens and when it ended", async () => {
  const plays: string[] = [];
  const now = Date.parse("2026-12-13T10:30:00Z");
  await mount({
    reply: "Fixed the flaky test.",
    usage: { inputTokens: 2_000, outputTokens: 300, cacheReadTokens: 1_500, cacheWriteTokens: 0, at: now - 5 * 60_000 },
    voice: { state: "idle", onPlay: () => plays.push("play"), onStop: () => plays.push("stop") },
    now,
  });
  expect(button("Copy reply")).not.toBeNull();
  expect(host.querySelector(".turn-tokens")?.textContent).toBe("2.0k in · 300 out · 1.5k cache");
  expect(host.querySelector(".turn-tokens")?.getAttribute("title")).toContain("read from the prompt cache: 1,500");
  expect(host.querySelector("time")?.textContent).toMatch(/5 min/);
  await act(async () => { button("Read the recap aloud")!.click(); });
  expect(plays).toEqual(["play"]);
});

test("while its recap is written or read, the turn's button stops it, and the recap stays under the turn", async () => {
  const plays: string[] = [];
  await mount({ reply: "r", voice: { state: "preparing", onPlay: () => plays.push("play"), onStop: () => plays.push("stop") } });
  expect(button("Read the recap aloud")).toBeNull();
  await act(async () => { button("Writing the recap; stop")!.click(); });
  expect(plays).toEqual(["stop"]);

  await mount({ reply: "r", recap: "The test was flaky because of a timeout.", voice: { state: "playing", onPlay: () => {}, onStop: () => {} } });
  expect(button("Stop reading")).not.toBeNull();
  const recap = host.querySelector("details.turn-recap");
  expect(recap?.hasAttribute("open")).toBe(false);
  expect(recap?.textContent).toContain("because of a timeout");
});

test("without voice only copy is offered; a turn with neither reply nor tokens draws nothing", async () => {
  await mount({ reply: "r" });
  expect(button("Read the recap aloud")).toBeNull();
  expect(button("Copy reply")).not.toBeNull();
  await mount({ reply: null });
  expect(host.querySelector(".turn-footer")).toBeNull();
  // A turn that ended on a tool call still shows what it spent.
  await mount({ reply: null, usage: { inputTokens: 10, outputTokens: 2, at: Date.now() } });
  expect(host.querySelector(".turn-tokens")?.textContent).toBe("10 in · 2 out");
  expect(button("Copy reply")).toBeNull();
});
