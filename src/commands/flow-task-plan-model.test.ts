// Flow 571: the resolver `flow task plan` runs with. Discovery is replaced.

import { describe, expect, spyOn, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { replaceRoutingLayer } from "../harness/routing/settings";
import { taskModelsHere } from "./flow-task-plan";

const session = { providerId: "ollama", modelId: "acme-medium-3" };

describe("taskModelsHere", () => {
  test("places each tier, keeps the session's model without routing settings, and reads the catalogue once", async () => {
    let reads = 0;
    const models = await taskModelsHere(".", {
      env: {},
      host: "keryx-shell",
      session,
      discover: async () => {
        reads += 1;
        return [{ name: "ollama", models: ["acme-large-5", "acme-medium-3", "acme-mini-2"] }];
      },
    });
    expect(models.deep.placement?.tiers).toEqual({ light: "acme-mini-2", standard: "acme-medium-3", deep: "acme-large-5" });
    // What the shell's dispatcher does with no `subagents` routing.
    expect([models.light.model, models.standard.model, models.deep.model]).toEqual(["acme-medium-3", "acme-medium-3", "acme-medium-3"]);
    expect(reads).toBe(1);
  });

  test("rows too old to switch models on are read again once, not once per tier", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "keryx-task-models-"));
    try {
      await mkdir(path.join(root, ".metaproject"), { recursive: true });
      const configDir = path.join(root, "config");
      const target = { providerId: "ollama", modelId: "acme-large-5" };
      await replaceRoutingLayer("user", { cwd: root, configDir }, { schemaVersion: 2, categories: { subagents: { mode: "model", target } } });
      const handed = path.join(root, "handed.json");
      await writeFile(handed, JSON.stringify([{ name: "ollama" }]), "utf8");
      let reloads = 0;
      const models = await taskModelsHere(root, {
        env: { KERYX_SESSION_CATALOG: handed },
        host: "keryx-shell",
        session,
        configDir,
        discover: async () => [{ name: "ollama", models: [] }],
        reload: async () => {
          reloads += 1;
          return [{ name: "ollama", models: ["acme-large-5", "acme-medium-3"], observedAt: new Date().toISOString() }];
        },
      });
      expect(Object.values(models).map((record) => record.model)).toEqual(["acme-large-5", "acme-large-5", "acme-large-5"]);
      expect(reloads).toBe(1);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test("an unreadable alias setting is noted once, not once per tier", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "keryx-task-models-"));
    await mkdir(path.join(root, ".metaproject"), { recursive: true });
    await writeFile(path.join(root, ".metaproject", "tasks.config.json"), "not json", "utf8");
    const errors = spyOn(console, "error").mockImplementation(() => {});
    try {
      await taskModelsHere(root, { env: {}, host: "claude-code", session });
      expect(errors.mock.calls.length).toBe(1);
      expect(String(errors.mock.calls[0]?.[0])).toStartWith("note: ");
    } finally {
      errors.mockRestore();
      await rm(root, { recursive: true, force: true });
    }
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
