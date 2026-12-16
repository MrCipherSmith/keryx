// Order dependence of the full Desktop run (flow 542, T20). bun's `mock.module` lasts for the whole process, so a test
// that replaces `platform/backend` must put the real module back when its file ends. FlowDetail.dom.test.tsx did not:
// every file that ran after it saw an `invoke` answering `{ ok, exitCode, stdout }` to `settings_get`, the project
// catalog read `settings.recentProjects` as undefined, and RightsEditor failed on `[...catalog.recent]`.
// "FlowDetail.dom" sorts before this file, so in a run of src/flows this file is the one that sees the leak.
import { expect, test } from "bun:test";
import { invoke } from "../platform/backend";

test("platform/backend is the real module again after FlowDetail.dom.test.tsx", async () => {
  const answer = await invoke<unknown>("settings_get").catch(() => "refused");
  // The real backend refuses outside Keryx.app (or answers from the dev bridge); it never answers with a command result.
  expect(typeof answer === "object" && answer !== null && "exitCode" in answer).toBe(false);
});
