// `_keryx/routing/get|set` (specification §3.9.3a) over the real pipe: the Routing tab of the
// client's Settings reads and saves the user's routing with no session on the connection.

import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { loadRouting } from "../harness/routing/settings";
import { loadShellConfig } from "../lib/shell-config";
import { KERYX_ACP_EXTENSION_METHODS as M } from "./profile";
import type { Frame } from "./server-harness.test-helpers";
import type { AcpRoutingSettings } from "./shell-routing";
import { ACP_CLIENT_METHODS } from "./protocol";
import { shellHarness, toolRound, type ShellHarness } from "./shell-profile.test-helpers";

const open: ShellHarness[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const h of open.splice(0)) await h.end();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function connect(profile: "shell" | "editor" = "shell"): { h: ShellHarness; configDir: string } {
  const configDir = mkdtempSync(path.join(tmpdir(), "keryx-acp-routing-"));
  dirs.push(configDir);
  const h = shellHarness({ profile, serverOptions: { shellConfigDir: configDir } });
  open.push(h);
  return { h, configDir };
}

async function call(h: ShellHarness, method: string, params: Record<string, unknown>): Promise<Frame> {
  const id = h.request(method, params);
  return h.waitFor((f) => f.id === id && f.method === undefined);
}

const settingsOf = (frame: Frame): AcpRoutingSettings => frame.result as unknown as AcpRoutingSettings;

test("the routing settings are read and saved with no session on the connection", async () => {
  const { h, configDir } = connect();
  await h.initialize();
  const cwd = h.projectDir;
  const first = settingsOf(await call(h, M.routingGet, { cwd }));
  expect(first.route).toBe(false);
  expect(first.tiers.enabled).toBe(false);
  expect(first.tiers.tiers.map((row) => row.tier)).toEqual(["strong", "middle", "light"]);

  // `/route` alone: the tiers are left as they were, at the same revision.
  const routed = settingsOf(await call(h, M.routingSet, { cwd, route: true }));
  expect(routed.route).toBe(true);
  expect(routed.tiers.revision).toBe(first.tiers.revision);
  expect(loadShellConfig(configDir).routingClassifier?.enabled).toBe(true);

  // The tiers, with `/route` switched back in the same request.
  const modelPools = { strong: [], middle: [{ provider: "openai", model: "two" }], light: [] };
  const tiers = { revision: first.tiers.revision, modelPools, enabled: true, replaceOverrides: false };
  const saved = settingsOf(await call(h, M.routingSet, { cwd, route: false, tiers }));
  expect(saved.route).toBe(false);
  expect(saved.tiers.enabled).toBe(true);
  expect(saved.tiers.revision).not.toBe(first.tiers.revision);
  expect(saved.tiers.tiers.find((row) => row.tier === "middle")?.user).toEqual([{ providerId: "openai", modelId: "two" }]);
  expect(loadRouting(cwd, configDir).classes.standard.candidates.map((candidate) => candidate.target.modelId)).toEqual(["two"]);

  // A write at the revision the form was read at before another save is refused, and saves nothing.
  const stale = await call(h, M.routingSet, { cwd, route: true, tiers });
  expect(stale.error?.code).toBe(-32602);
  expect(stale.error?.message).toContain("revision conflict");
  expect(settingsOf(await call(h, M.routingGet, { cwd })).route).toBe(false);
});

test("a session's running turn does not defer the routing settings", async () => {
  const configDir = mkdtempSync(path.join(tmpdir(), "keryx-acp-routing-"));
  dirs.push(configDir);
  const h = shellHarness({
    serverOptions: { shellConfigDir: configDir },
    rounds: [toolRound("c1", "shell_exec", { command: "true", description: "wait" }), [{ kind: "text_delta", text: "done" }, { kind: "model_end" }]],
  });
  open.push(h);
  await h.initialize();
  const { sessionId } = await h.newSession();
  const promptId = h.prompt(sessionId, "work");
  // The turn now waits for the tool's approval: it is running.
  const ask = await h.waitFor((f) => f.method === ACP_CLIENT_METHODS.sessionRequestPermission);
  const command = (await call(h, M.command, { sessionId, name: "routing", args: "tiers" })).result as { text: string; _meta: { keryx: { refused?: true } } };
  expect(command).toMatchObject({ text: "main is busy: command deferred", _meta: { keryx: { refused: true } } });
  const cwd = h.projectDir;
  const { tiers } = settingsOf(await call(h, M.routingGet, { cwd }));
  expect(settingsOf(await call(h, M.routingSet, { cwd, route: true })).route).toBe(true);
  const saved = await call(h, M.routingSet, { cwd, tiers: { revision: tiers.revision, modelPools: { strong: [], middle: [], light: [] }, enabled: true, replaceOverrides: false } });
  expect(settingsOf(saved).tiers.enabled).toBe(true);
  h.respond(ask.id, { result: { outcome: { outcome: "selected", optionId: "allow_once" } } });
  await h.waitFor((f) => f.id === promptId && f.method === undefined);
});

test("bad routing requests are refused, and the editor profile does not serve them", async () => {
  const { h } = connect();
  expect((await call(h, M.routingGet, {})).error?.code).toBe(-32600);
  await h.initialize();
  expect((await call(h, M.routingGet, { cwd: 1 })).error?.code).toBe(-32602);
  expect((await call(h, M.routingSet, {})).error?.code).toBe(-32602);
  expect((await call(h, M.routingSet, { route: "on" })).error?.code).toBe(-32602);
  expect((await call(h, M.routingSet, { tiers: { revision: "old", modelPools: {}, enabled: true, replaceOverrides: false } })).error?.code).toBe(-32602);

  const editor = connect("editor").h;
  await editor.initialize();
  expect((await call(editor, M.routingGet, {})).error?.code).toBe(-32601);
});
