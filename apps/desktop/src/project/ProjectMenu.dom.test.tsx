import { afterAll, beforeAll, expect, test } from "bun:test";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";

let root: Root;
let host: HTMLElement;
let React: typeof import("react");
let ProjectMenu: typeof import("./ProjectMenu").ProjectMenu;

beforeAll(async () => {
  registerDom();
  React = await import("react");
  ProjectMenu = (await import("./ProjectMenu")).ProjectMenu;
  host = document.createElement("div");
  document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});

afterAll(async () => {
  await React.act(async () => root.unmount());
  await unregisterDom();
});

test("Run counts actionable findings and refreshes after a recommended command exits", async () => {
  let callback: ((code: number | null, tabId: number) => void) | undefined;
  let refreshes = 0;
  const run = async (args: readonly string[], _title: string, done?: typeof callback) => {
    expect(args).toEqual(["gdgraph", "build"]);
    callback = done;
    return true;
  };
  await React.act(async () => root.render(React.createElement(ProjectMenu, {
    run, onEnrich: () => {}, recheck: () => { refreshes++; },
    metadata: { cwd: "/repo", report: { schemaVersion: 1, project: "ready", graph: { state: "stale" }, wiki: { state: "disabled" } } },
  })));
  expect(host.querySelector(".project-run-badge")?.textContent).toBe("1");
  await React.act(async () => host.querySelector("button")?.click());
  const action = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) => item.textContent?.includes("Rebuild code graph"));
  await React.act(async () => action?.click());
  callback?.(0, 1);
  expect(refreshes).toBe(1);
});

test("a late metadata read from the previous project cannot replace the current result", async () => {
  const { useProjectMetadata } = await import("./useProjectMetadata");
  let resolveOld: (value: unknown) => void = () => { throw new Error("Old project did not start checking"); };
  const first = new Promise<unknown>((resolve) => { resolveOld = resolve; });
  const load = (cwd: string) => cwd === "/old" ? first : Promise.resolve({ schemaVersion: 1, project: "absent" });
  function Status({ cwd }: { cwd: string }) {
    const { result } = useProjectMetadata(cwd, true, load);
    return React.createElement("div", null, result?.report?.project ?? "waiting");
  }
  const render = (cwd: string) => React.act(async () => root.render(React.createElement(Status, { cwd })));
  await render("/old");
  expect(host.textContent).toBe("waiting");
  await render("/new");
  expect(host.textContent).toBe("absent");
  await React.act(async () => resolveOld({ schemaVersion: 1, project: "incomplete", reason: "old" }));
  expect(host.textContent).toBe("absent");
});
