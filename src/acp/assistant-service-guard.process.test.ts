// ADR-0002, decision 3: while a live assistant service owns the chat, a `keryx acp --profile assistant` that anyone
// else spawned (Keryx Desktop) refuses to open it, with the reason. With no service, the same process serves as before.

import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Subprocess } from "bun";
import { writeServiceState } from "../assistant/service-state";
import { AcpProcessClient } from "./process-client.test-helpers";

let base: string | undefined;
let client: AcpProcessClient | undefined;
let stand: Subprocess | undefined;
afterEach(async () => {
  await client?.kill();
  client = undefined;
  stand?.kill("SIGKILL");
  stand = undefined;
  if (base !== undefined) rmSync(base, { recursive: true, force: true });
  base = undefined;
});

function sandbox(): { root: string; project: string; dataDir: string; fixture: string; configDir: string } {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-service-guard-")));
  const project = path.join(base, "project");
  const dataDir = path.join(base, "data");
  mkdirSync(project, { recursive: true });
  mkdirSync(dataDir, { recursive: true });
  const fixture = path.join(base, "fixture.json");
  writeFileSync(fixture, JSON.stringify({ turns: [] }), "utf8");
  return { root: base, project, dataDir, fixture, configDir: path.join(base, "keryx") };
}

async function openSession(box: ReturnType<typeof sandbox>): Promise<{ error?: { message: string } }> {
  client = new AcpProcessClient({ fixture: box.fixture, cwd: box.project, dataDir: box.dataDir, homeRoot: box.root, extraArgs: ["--profile", "assistant"] });
  const init = client.request("initialize", { protocolVersion: 1, clientCapabilities: {} });
  await client.waitFor((m) => m.id === init, "initialize");
  const id = client.request("session/new", { cwd: box.project, mcpServers: [] });
  return (await client.waitFor((m) => m.id === id, "session/new")) as { error?: { message: string } };
}

test("a live service that is not this process's parent: the chat refuses every session and names the service", async () => {
  const box = sandbox();
  // A live process standing in for the service; the client's `keryx acp` is not its child.
  stand = Bun.spawn(["sleep", "30"]);
  writeServiceState(box.configDir, { pid: stand.pid, child: { state: "running", restarts: 0 } });
  const reply = await openSession(box);
  expect(reply.error?.message).toContain("The background assistant runs the assistant chat");
}, 60_000);

test("no service: the same chat opens a session as before", async () => {
  const box = sandbox();
  const reply = await openSession(box);
  expect(reply.error).toBeUndefined();
}, 60_000);
