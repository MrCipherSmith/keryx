// Scenario 7 (AV-1.2): `keryx_query` reads a project's state and answers directly, without asking the owner; a command
// that changes something is refused there and goes to a confirmation card naming the exact command, which does nothing
// until the owner says yes.

import { afterEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import path from "node:path";
import { ACP_CLIENT_METHODS } from "../../../src/acp/protocol";
import { callsOf } from "../../../src/acp/shell-profile.test-helpers";
import { until } from "../../../src/remote/remote.test-helpers";
import { startWorld, type World } from "./harness";

let world: World | undefined;
afterEach(async () => {
  await world?.stop();
  world = undefined;
});

/** What the chat showed of the tool call `name`: its raw outputs. */
function outputsOf(w: World, name: string): string {
  return callsOf(w.chat.frames, name)
    .updates.map((u) => String(u.rawOutput ?? ""))
    .join("\n");
}

test("a read goes through unasked, a changing command is refused as a query and asks on a card that, declined, runs nothing", async () => {
  world = await startWorld({ scenario: "keryx-query", operatorCards: true });
  const { chat, sessionId, alpha } = world;
  const mode = chat.request("session/set_mode", { sessionId, modeId: "auto" });
  await chat.waitFor((f) => f.id === mode);

  const { promptId } = await world.ownerSaysInTelegram("what flows does alpha have, and start one called Cleanup");

  // The only thing the owner is asked is the card for the changing command; the read raised no question of its own.
  const card = await chat.waitFor((f) => f.method === ACP_CLIENT_METHODS.sessionRequestPermission);
  const shown = JSON.stringify(card.params);
  expect(shown).toContain("Command: keryx flow init --title Cleanup");
  expect(shown).toContain(`Project: ${alpha}`);
  chat.respond(card.id, { result: { outcome: { outcome: "selected", optionId: "reject_once" } } });
  await world.turnEnded(promptId);

  // Exactly one card was shown: for `flow init`, none for `flow list` and none for the refused query.
  expect(chat.frames.filter((f) => f.method === ACP_CLIENT_METHODS.sessionRequestPermission)).toHaveLength(1);
  // The read ran in alpha and its output came back (an empty project still answers).
  const read = outputsOf(world, "keryx_query");
  expect(read).toContain(`$ keryx flow list  (in ${alpha}`);
  // The same tool refused the change and ran nothing.
  expect(read).toContain("keryx_query refused");
  expect(read).toContain("nothing was run");
  // Declined: no flow was created.
  expect(existsSync(path.join(alpha, ".metaproject", "flows"))).toBe(false);
  // The owner reads the outcome in Telegram.
  await until(() => world!.telegramMessages().some((message) => message.text.includes("you declined")), "the outcome in Telegram");
}, 30_000);
