// Scenario (AV-4.3): every shell command the assistant chat runs is in the audit journal. One runs unasked in trust
// mode; one waits for the owner's yes on the Desktop card. `keryx assistant audit` then lists both, newest first, saying
// how each was let run (by the mode, or on the card in Desktop, linked to its request record) and how it ended.

import { afterEach, expect, test } from "bun:test";
import { ACP_CLIENT_METHODS } from "../../../src/acp/protocol";
import { assistantCommand } from "../../../src/commands/assistant";
import type { ShellAuditRecord } from "../../../src/assistant/shell-audit";
import { startWorld, type World } from "./harness";

let world: World | undefined;
afterEach(async () => {
  await world?.stop();
  world = undefined;
});

/** What `keryx assistant audit --json` prints for the world's assistant directory. */
async function auditJson(dir: string): Promise<{ records: ShellAuditRecord[]; problems: string[] }> {
  const printed: string[] = [];
  const realLog = console.log;
  console.log = (...parts: unknown[]): void => {
    printed.push(parts.map(String).join(" "));
  };
  try {
    await assistantCommand(["audit", "--json", "--dir", dir]);
  } finally {
    console.log = realLog;
  }
  return JSON.parse(printed.join("\n")) as { records: ShellAuditRecord[]; problems: string[] };
}

test("a command run unasked in trust and one allowed on the Desktop card are both in `keryx assistant audit`", async () => {
  world = await startWorld({ scenario: "shell-audit" });
  const { chat, sessionId } = world;

  const trust = chat.request("session/set_mode", { sessionId, modeId: "trust" });
  await chat.waitFor((f) => f.id === trust);
  const first = await world.ownerSaysInTelegram("say first-run in the shell");
  await world.turnEnded(first.promptId);
  expect(chat.frames.some((f) => f.method === ACP_CLIENT_METHODS.sessionRequestPermission)).toBe(false);

  const ask = chat.request("session/set_mode", { sessionId, modeId: "ask" });
  await chat.waitFor((f) => f.id === ask);
  const second = await world.ownerSaysInTelegram("now say second-run");
  const card = await chat.waitFor((f) => f.method === ACP_CLIENT_METHODS.sessionRequestPermission);
  chat.respond(card.id, { result: { outcome: { outcome: "selected", optionId: "allow_once" } } });
  await world.turnEnded(second.promptId);
  expect(world.chatReply()).toContain("Ran it after you allowed it.");

  const { records, problems } = await auditJson(world.dir);
  expect(problems).toEqual([]);
  expect(records.map((record) => record.command)).toEqual(["echo second-run", "echo first-run"]);
  expect(records[0]).toMatchObject({
    sessionId,
    mode: "ask",
    approval: { via: "card", requestId: card.id, by: "owner", where: "desktop", decision: "allow" },
    end: { status: "exited", exitCode: 0, outputTail: "second-run" },
  });
  expect(typeof records[0]?.approval.recordId).toBe("string");
  expect(records[1]).toMatchObject({ mode: "trust", approval: { via: "mode" }, end: { status: "exited", exitCode: 0, outputTail: "first-run" } });
}, 20_000);
