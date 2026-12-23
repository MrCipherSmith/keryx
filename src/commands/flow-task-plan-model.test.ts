// Flow 571: the resolver `flow task plan` runs with. Discovery is replaced.

import { describe, expect, test } from "bun:test";
import { taskModelsHere } from "./flow-task-plan";

const session = { providerId: "acme", modelId: "acme-medium-3" };

describe("taskModelsHere", () => {
  test("gives each tier its model and reads the catalogue once", async () => {
    let reads = 0;
    const models = await taskModelsHere(".", {
      env: {},
      host: "keryx-shell",
      session,
      discover: async () => {
        reads += 1;
        return [{ name: "acme", models: ["acme-large-5", "acme-medium-3", "acme-mini-2"] }];
      },
    });
    expect([models.light.model, models.standard.model, models.deep.model]).toEqual(["acme-mini-2", "acme-medium-3", "acme-large-5"]);
    expect(reads).toBe(1);
  });

  test("failed discovery is a reason in every record, not a throw", async () => {
    const models = await taskModelsHere(".", {
      env: {},
      host: "keryx-shell",
      session,
      discover: async () => {
        throw new Error("offline");
      },
    });
    for (const record of Object.values(models)) {
      expect(record).toMatchObject({ inherit: true, reason_id: "discovery-failed" });
    }
  });
});
