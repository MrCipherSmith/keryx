import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";
import type { BlameResult } from "./BlameGutter";
import type { BlameLine, BlameLines } from "./types";

type Api = (cwd: string, rev: string, path: string) => Promise<BlameLines>;

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let BlameCell: typeof import("./BlameGutter").BlameCell;
let BlameNotice: typeof import("./BlameGutter").BlameNotice;
let useBlame: typeof import("./BlameGutter").useBlame;
let last: BlameResult | undefined;

beforeAll(async () => {
  registerDom();
  const React = await import("react");
  const client = await import("react-dom/client");
  act = React.act as unknown as typeof act;
  ({ BlameCell, BlameNotice, useBlame } = await import("./BlameGutter"));
  host = document.createElement("div");
  document.body.append(host);
  root = client.createRoot(host);
});
beforeEach(async () => {
  last = undefined;
  await act(() => root.render(null));
});
afterAll(async () => {
  await act(() => root.unmount());
  await unregisterDom();
});

function Probe(props: { rev: string; enabled: boolean; api: Api }) {
  const view = useBlame({ cwd: "/repo", path: "src/a.ts", ...props });
  last = view;
  return <BlameNotice state={view.state} message={view.message} />;
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const COMMITTED: BlameLine = { author: "Ann", date: "2026-12-01", commit: "abc1234def5678", committed: true };
const PENDING: BlameLine = { author: "You", date: "", commit: "", committed: false };

test("requests no blame while disabled", async () => {
  const calls: string[] = [];
  const api: Api = async (_cwd, rev) => {
    calls.push(rev);
    return { rev, lines: {}, timedOut: false };
  };
  await act(() => root.render(<Probe rev="WORKTREE" enabled={false} api={api} />));
  await act(() => flush());
  expect(calls).toHaveLength(0);
  expect(last?.state).toBe("off");
});

test("renders committed lines with author, date and short hash, and marks uncommitted ones", async () => {
  await act(() =>
    root.render(
      <>
        <BlameCell line={COMMITTED} />
        <BlameCell line={PENDING} />
        <BlameCell line={undefined} />
      </>,
    ),
  );
  const cells = host.querySelectorAll(".changes-blame");
  expect(cells).toHaveLength(3);
  expect(cells[0]?.textContent).toBe("Ann · 2026-12-01 · abc1234");
  expect(cells[1]?.textContent).toBe("not committed");
  expect(cells[2]?.textContent).toBe("");
});

test("shows the timeout reason without hiding the state", async () => {
  const api: Api = async (_cwd, rev) => ({ rev, lines: { 1: COMMITTED }, timedOut: true });
  await act(() => root.render(<Probe rev="WORKTREE" enabled api={api} />));
  await act(() => flush());
  expect(last?.state).toBe("timedOut");
  expect(last?.lines[1]).toMatchObject({ author: "Ann" });
  const notice = host.querySelector(".changes-blame-notice");
  expect(notice?.textContent).toContain("timed out");
});

test("ignores a late response for a revision that is no longer requested", async () => {
  const first = deferred<BlameLines>();
  const second = deferred<BlameLines>();
  const api: Api = (_cwd, rev) => (rev === "r1" ? first.promise : second.promise);
  await act(() => root.render(<Probe rev="r1" enabled api={api} />));
  await act(() => root.render(<Probe rev="r2" enabled api={api} />));
  await act(() => {
    second.resolve({ rev: "r2", lines: { 1: { ...COMMITTED, author: "Second" } }, timedOut: false });
    return flush();
  });
  await act(() => {
    first.resolve({ rev: "r1", lines: { 1: { ...COMMITTED, author: "First" } }, timedOut: false });
    return flush();
  });
  expect(last?.state).toBe("ready");
  expect(last?.lines[1]).toMatchObject({ author: "Second" });
});
