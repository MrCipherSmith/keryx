import { afterAll, beforeAll, beforeEach, expect, mock, test } from "bun:test";
import type { Root } from "react-dom/client";
import type { IssueFlowRef, IssueRef } from "../../../../src/integrations/issues-contract";
import type { IssuesAction, requestIssues } from "../platform/issues";
import { registerDom, unregisterDom } from "../test/dom";
import type { IssueOriginRequest } from "./IssueOriginDetail";
import type { WorkAction } from "./IssueWork";

// Flow 565: a closed Flow takes no part in choosing the Flow an issue's work goes on with. Each case has an open-Flow control.

const transfers: Array<{ target: string; flowDir: string | undefined }> = [];
// bun keeps a mocked module for the whole process: keep the real one to put back when this file ends.
const realBackend = { ...(await import("../platform/backend")) };
mock.module("../platform/backend", () => ({
  invoke: async (command: string, args?: { target: string; intent: { flowDir?: string } }) => {
    if (command !== "issues_transfer" || !args) throw new Error(`Unexpected command ${command}`);
    transfers.push({ target: args.target, flowDir: args.intent.flowDir });
  },
  backend: async () => ({ kind: "none" }), isTauri: () => false, listen: async () => () => {},
}));

let React: typeof import("react");
let useIssueWork: typeof import("./IssueWork").useIssueWork;
let root: Root;
let host: HTMLElement;

beforeAll(async () => {
  registerDom();
  React = await import("react");
  ({ useIssueWork } = await import("./IssueWork"));
  host = document.createElement("div");
  document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});
beforeEach(async () => {
  transfers.length = 0;
  await React.act(async () => root.render(null));
});
afterAll(async () => {
  await React.act(async () => root.unmount());
  host.remove();
  await unregisterDom();
  mock.module("../platform/backend", () => realBackend);
});

const here = "/checkout";
const sibling = "/sibling";
const ref: IssueRef = { host: "github.com", nodeId: "I_a", repositoryId: "R_a", owner: "org", repo: "sample", number: 3, url: "https://github.com/org/sample/issues/3" };
const flow = (flowDir: string, status: NonNullable<IssueFlowRef["status"]>, cwd = here): IssueFlowRef =>
  ({ cloneId: "clone", id: flowDir.slice(0, 3), flowDir, status, cwd });

interface Case { flows: IssueFlowRef[]; launch?: IssueFlowRef; origin?: IssueOriginRequest; flowDir?: string }

/** Runs one action on an issue with these Flows and reports where it went. */
async function run(action: WorkAction, { flows, launch, origin, flowDir }: Case) {
  const prepared: Array<string | undefined> = [];
  const shown: string[] = [];
  const session = { sessionId: "s1", project: { cwd: here } };
  const request: typeof requestIssues = async <T,>(_cwd: string, _login: string, operation: IssuesAction, args: object) => {
    if (operation === "prepare-flow") prepared.push((args as { flowDir?: string }).flowDir);
    return { projects: [{ cwd: here }], checkout: { cwd: here }, flows, session, ...(launch ? { launch: { flow: launch } } : {}) } as T;
  };
  let work!: ReturnType<typeof useIssueWork>;
  function Host() {
    work = useIssueWork({
      cwd: here, ready: false, canPrepare: true, notifyError: () => {}, showSession: async () => {}, showFlow: (dir) => { shown.push(dir); },
    }, request);
    return <div>{work.chooser}</div>;
  }
  await React.act(async () => root.render(<Host key={crypto.randomUUID()} />));
  await React.act(async () => { await work.run({ action, login: "fixture", ref, ...(origin ? { origin } : {}), ...(flowDir ? { flowDir } : {}) }); });
  const choices = [...host.querySelectorAll('[role="dialog"] button')].map((b) => b.textContent ?? "").filter((text) => text.includes(" · "));
  return { prepared, shown, choices, transfers: [...transfers] };
}

const nothing = { prepared: [], shown: [], choices: [], transfers: [] };

test("two open Flows ask which one; a closed one is neither counted nor listed", async () => {
  const [a, b, dropped] = [flow("001-a", "ready"), flow("002-b", "in-progress"), flow("003-dropped", "closed")];
  expect(await run("prepare-flow", { flows: [a, b, dropped] })).toEqual({ ...nothing, choices: ["001-a · ready", "002-b · in-progress"] });
  expect(await run("prepare-flow", { flows: [dropped, a] })).toEqual({ ...nothing, prepared: [undefined] });
  expect(await run("open-flow", { flows: [dropped, a] })).toEqual({ ...nothing, shown: ["001-a"] });
});

test("an open Flow in a sibling checkout moves the user there; a closed one does not", async () => {
  expect(await run("prepare-flow", { flows: [flow("001-a", "ready", sibling)] }))
    .toEqual({ ...nothing, transfers: [{ target: sibling, flowDir: "001-a" }] });
  transfers.length = 0;
  const dropped = flow("003-dropped", "closed", sibling);
  expect(await run("prepare-flow", { flows: [dropped] })).toEqual({ ...nothing, prepared: [undefined] });
  expect(await run("prepare-flow", { flows: [dropped], launch: dropped })).toEqual({ ...nothing, prepared: [undefined] });
  // Named, but closed since: the core decides, without a move first.
  expect(await run("prepare-flow", { flows: [dropped], flowDir: "003-dropped" })).toEqual({ ...nothing, prepared: ["003-dropped"] });
});

test("an issue with only closed Flows goes straight to a new one", async () => {
  const flows = [flow("003-dropped", "closed"), flow("004-dropped", "closed", sibling)];
  expect(await run("prepare-flow", { flows })).toEqual({ ...nothing, prepared: [undefined] });
});

test("a session keeps its own open Flow and lets go of a closed one", async () => {
  const [own, other] = [flow("001-a", "ready"), flow("002-b", "ready")];
  const origin = { sessionId: "s1" };
  expect(await run("prepare-flow", { flows: [own, other], launch: own, origin })).toEqual({ ...nothing, prepared: ["001-a"] });
  const dropped = flow("003-dropped", "closed");
  expect(await run("prepare-flow", { flows: [dropped, other], launch: dropped, origin })).toEqual({ ...nothing, prepared: [undefined] });
});

test("a closed Flow can still be opened to read when it is the one asked for or the only one", async () => {
  const [dropped, other] = [flow("003-dropped", "closed"), flow("001-a", "ready")];
  expect(await run("open-flow", { flows: [dropped, other], origin: { flowDir: "003-dropped" } })).toEqual({ ...nothing, shown: ["003-dropped"] });
  expect(await run("open-flow", { flows: [dropped] })).toEqual({ ...nothing, shown: ["003-dropped"] });
});
