// Flow 571, AC3, AC4 and AC10: `flow task plan` stores the model its tier means.
// The resolver is replaced, so no test here reads a provider catalogue.

import { afterEach, describe, expect, test } from "bun:test";
import path from "node:path";
import { taskPlanLines } from "../commands/flow-task-plan";
import type { ModelTier } from "../gdskills/model-tier";
import { resolveTaskTierModel, type TaskTierModelInput } from "../gdskills/task-tier-model";
import { originDeps, originRoot, readRawFlow, type OriginRoot } from "./origin.test-helpers";
import { createFlowService } from "./service";
import type { TaskModelResolver } from "./task-plan";

const roots: OriginRoot[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await root.cleanup();
});

/** A resolver over the real pure rules, for a host and catalogue the test states. */
function resolver(input: Omit<TaskTierModelInput, "tier">): TaskModelResolver {
  const at = (tier: ModelTier) => resolveTaskTierModel({ ...input, tier });
  return async () => ({ light: at("light"), standard: at("standard"), deep: at("deep") });
}

const DISCOVERED: Omit<TaskTierModelInput, "tier"> = {
  host: "keryx-shell",
  session: { providerId: "acme", modelId: "acme-medium-3" },
  catalog: [{ name: "acme", models: ["acme-large-5", "acme-medium-3", "acme-mini-2"] }],
};

async function planned(taskModels: TaskModelResolver) {
  const project = await originRoot();
  roots.push(project);
  const root = project.root;
  const service = createFlowService({ ...originDeps(), taskModels });
  const created = await service.init({ cwd: root, title: "Model" });
  const id = String(created.flow.id);
  await service.taskAdd({ cwd: root, id, title: "code", kind: "implement" });
  const taskId = (await service.get({ cwd: root, id })).tasks.at(-1)!.id;
  const plan = async (extra: { tier?: string; reason?: string } = {}) => {
    const next = await service.taskPlan({ cwd: root, id, taskId, files: ["a.ts"], ...extra });
    return next.tasks.find((task) => task.id === taskId)!;
  };
  return { root, service, id, taskId, dir: created.dir, plan };
}

describe("flow task plan records the model", () => {
  test("a resolved model is stored as the resolver returned it, and an override resolves its own tier", async () => {
    const taskModels = resolver(DISCOVERED);
    const all = await taskModels(".");
    const { plan } = await planned(taskModels);

    const task = await plan();
    expect(task.tier?.value).toBe("standard");
    expect(task.model).toEqual(all.standard);
    expect(task.model).toMatchObject({ provider: "acme", model: "acme-medium-3", source: "discovered" });

    const overridden = await plan({ tier: "deep", reason: "hard" });
    expect(overridden.model).toEqual(all.deep);
    expect(overridden.model?.model).toBe("acme-large-5");
    expect(taskPlanLines(overridden)[0]).toBe("      tier: deep (override) · model: acme-large-5 (acme)");
  });

  test("a re-plan resolves again, and a host alias is shown as the model", async () => {
    let calls = 0;
    const { plan } = await planned(async (cwd) => {
      calls += 1;
      return resolver(calls === 1 ? DISCOVERED : { ...DISCOVERED, host: "claude-code" })(cwd);
    });
    expect((await plan()).model?.model).toBe("acme-medium-3");
    const again = await plan();
    expect(again.model).toMatchObject({ provider: "anthropic", model: "sonnet", source: "host-alias" });
    expect(taskPlanLines(again)[0]).toBe("      tier: standard · model: sonnet (anthropic)");
  });

  test("when nothing resolves the task keeps the session's model and says why", async () => {
    const { plan } = await planned(resolver({ ...DISCOVERED, catalog: [] }));
    const task = await plan();
    expect(task.model).toMatchObject({ inherit: true, source: "session-fallback", reason_id: "no-models" });
    expect(taskPlanLines(task)[0]).toBe(`      tier: standard · model: session's model (${task.model!.reason})`);
  });

  test("a resolver that throws does not refuse the plan", async () => {
    const { plan } = await planned(async () => {
      throw new Error("catalogue unreadable");
    });
    const task = await plan();
    expect(task.files).toEqual(["a.ts"]);
    expect(task.model).toMatchObject({ tier: "standard", inherit: true, model: null, reason_id: "resolver-failed" });
    expect(task.model?.reason).toContain("catalogue unreadable");
  });

  test("the resolver runs outside the flow lock", async () => {
    // A write to the same flow from inside the resolver waits on the lock, and fails, if the plan holds it.
    const hook: { during?: () => Promise<unknown> } = {};
    const set = await planned(async (cwd) => {
      await hook.during?.();
      return resolver(DISCOVERED)(cwd);
    });
    hook.during = () => set.service.taskAdd({ cwd: set.root, id: set.id, title: "beside", kind: "docs" });
    const task = await set.plan();
    expect(task.model?.model).toBe("acme-medium-3");

    const raw = await readRawFlow(set.root, path.relative(set.root, path.resolve(set.root, set.dir)));
    expect(raw.tasks.at(-1)?.title).toBe("beside");
    expect(raw.tasks.find((item) => item.id === set.taskId)?.model).toEqual(task.model!);
  });
});
