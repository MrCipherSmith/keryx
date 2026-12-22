// A turn that hands back the results of commands the operator ran from the client's Run button, in a session
// shared to the Team Hub (review LOGIC-W35-001): nobody typed it, so the Hub is told it is `automatic`, while a
// prompt typed at the desktop is `operator`.

import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ProviderPort } from "../harness/provider/types";
import { allowCheckout, saveEnrollment } from "../lib/hub-machine/config";
import { liveShellContextHeader, liveShellStreamHeader, liveShellSyncedHeader } from "../remote-control/live-shell";
import { liveShellTurnOriginHeader, type LiveShellOriginUpdate } from "../remote-control/live-shell-origin";
import { gate } from "./child-channel.test-helpers";
import { loadAcpFixtureProvider } from "./fixture-provider";
import { KERYX_ACP_EXTENSION_METHODS } from "./profile";
import { ACP_AGENT_METHODS, KERYX_HUB_SHARE_UPDATE } from "./protocol";
import type { Frame } from "./server-harness.test-helpers";
import { isUpdate, removeFixtureFiles, shellHarness, textRound, updateOf } from "./shell-profile.test-helpers";

const POLL_MS = 20;
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
  removeFixtureFiles();
});

function fakeHub() {
  const posts: LiveShellOriginUpdate[] = [];
  const waiters: Array<{ done: () => boolean; resolve: () => void }> = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      if (request.method === "DELETE") return new Response(null, { status: 204 });
      posts.push(JSON.parse(await request.text()) as LiveShellOriginUpdate);
      for (const waiter of [...waiters]) {
        if (!waiter.done()) continue;
        waiters.splice(waiters.indexOf(waiter), 1);
        waiter.resolve();
      }
      return Response.json({ command: null }, { headers: { [liveShellContextHeader]: "1", [liveShellStreamHeader]: "1", [liveShellSyncedHeader]: "1", [liveShellTurnOriginHeader]: "1" } });
    },
  });
  return {
    origin: server.url.origin,
    posts,
    until: (done: () => boolean): Promise<void> => (done() ? Promise.resolve() : new Promise((resolve) => waiters.push({ done, resolve }))),
    stop: (): Promise<void> => server.stop(true),
  };
}

const RESULTS = [{ runId: "run-1", command: "bun test", state: "exited", exitCode: 0, durationMs: 1200, output: "1 pass" }];

test("the turn that hands back terminal results is automatic to the Hub; a typed prompt is operator", async () => {
  const hub = fakeHub();
  const root = mkdtempSync(path.join(tmpdir(), "keryx-acp-terminal-hub-share-"));
  const configDir = path.join(root, "config");
  mkdirSync(configDir, { mode: 0o700 });
  // Each model call is held until its gate opens, so the Hub sees each turn busy under its id.
  const gates = [gate(), gate()];
  const fixture = path.join(root, "rounds.json");
  writeFileSync(fixture, JSON.stringify({ turns: [textRound("typed answer"), textRound("results read")] }), "utf8");
  const base = loadAcpFixtureProvider(fixture);
  let calls = 0;
  const provider: ProviderPort = {
    describe: () => base.describe(),
    stream: (request, opts) => {
      const held = gates[calls++]!;
      return (async function* () {
        await held.promise;
        yield* base.stream(request, opts);
      })();
    },
  };
  const h = shellHarness({
    storedMode: "trust",
    clientCapabilities: { _meta: { keryx: { terminal: true, terminalResults: true } } },
    serverOptions: { provider, shellConfigDir: configDir, hubSharePollMsTestOnly: POLL_MS },
  });
  cleanups.push(async () => {
    for (const g of gates) g.open();
    await h.end();
    await hub.stop();
    rmSync(root, { recursive: true, force: true });
  });
  expect(Bun.spawnSync(["git", "-C", h.projectDir, "init", "-q"]).exitCode).toBe(0);
  saveEnrollment(configDir, { hubUrl: hub.origin, machineId: "machine-1", secret: "s".repeat(43) });
  allowCheckout(configDir, { projectId: "project-1", checkoutId: "checkout-1", cwd: h.projectDir, profileId: "profile-1" });
  await h.initialize();
  const { sessionId } = await h.newSession();
  const shareId = h.request(KERYX_ACP_EXTENSION_METHODS.command, { sessionId, name: "remote-control", args: "hub on" });
  expect((await h.waitFor((f) => f.id === shareId && f.method === undefined)).error).toBeUndefined();
  await h.waitFor((frame: Frame) => isUpdate(KERYX_HUB_SHARE_UPDATE)(frame) && (updateOf(frame)["hubShare"] as { state?: unknown } | undefined)?.state === "shared");

  const originsOf = (turnId: string | undefined) => [...new Set(hub.posts.filter((post) => post.turnId === turnId).map((post) => post.turnOrigin))];
  const busyTurn = (): string | undefined => (hub.posts.at(-1)?.busy === true ? hub.posts.at(-1)?.turnId : undefined);

  const typed = h.request(ACP_AGENT_METHODS.sessionPrompt, { sessionId, prompt: [{ type: "text", text: "a typed line" }] });
  await hub.until(() => busyTurn() !== undefined);
  const typedTurn = busyTurn();
  gates[0]!.open();
  await h.waitFor((f) => f.id === typed && f.method === undefined);

  const results = h.request(ACP_AGENT_METHODS.sessionPrompt, {
    sessionId,
    prompt: [{ type: "text", text: "ran 1 command" }],
    _meta: { keryx: { terminalResults: RESULTS } },
  });
  await hub.until(() => busyTurn() !== undefined && busyTurn() !== typedTurn);
  const resultsTurn = busyTurn();
  gates[1]!.open();
  expect((await h.waitFor((f) => f.id === results && f.method === undefined)).error).toBeUndefined();

  expect(originsOf(typedTurn)).toEqual(["operator"]);
  expect(originsOf(resultsTurn)).toEqual(["automatic"]);
}, 60_000);
