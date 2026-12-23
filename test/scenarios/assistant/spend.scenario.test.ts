// Scenario (ADR-0006, slice S1): the owner asks the assistant to have alpha run the tests. The project's session, a second
// ACP connection of its own, had already worked for the owner; after the assistant's send it works for the assistant.
// `keryx assistant spend` shows the chat's calls and that session's calls from the send on as the assistant's, and the
// earlier call as the owner's own.

import { afterEach, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { KERYX_ACP_EXTENSION_METHODS } from "../../../src/acp/profile";
import { ACP_CLIENT_METHODS } from "../../../src/acp/protocol";
import { driveTurn, shellHarness, textRound, type ShellHarness } from "../../../src/acp/shell-profile.test-helpers";
import { ADDRESS_BOOK_ENV, readAddressBook } from "../../../src/assistant/address-book";
import type { SpendReport } from "../../../src/assistant/spend";
import { SPEND_LEDGER_ENV } from "../../../src/assistant/spend-ledger";
import { assistantCommand } from "../../../src/commands/assistant";
import { until } from "../../../src/remote/remote.test-helpers";
import { startWorld, type World } from "./harness";

let world: World | undefined;
let session: ShellHarness | undefined;
const before = [ADDRESS_BOOK_ENV, SPEND_LEDGER_ENV].map((name) => [name, process.env[name]] as const);
afterEach(async () => {
  try {
    await session?.end();
    if (session !== undefined) rmSync(session.projectDir, { recursive: true, force: true });
    await world?.stop();
  } finally {
    world = undefined;
    session = undefined;
    for (const [name, value] of before) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

/** What `keryx assistant spend <args>` prints. */
async function spend(dir: string, ...args: string[]): Promise<string> {
  const printed: string[] = [];
  const log = console.log;
  console.log = (...parts: unknown[]) => void printed.push(parts.map(String).join(" "));
  try {
    await assistantCommand(["spend", "--since", "24h", ...args, "--dir", dir]);
  } finally {
    console.log = log;
  }
  return printed.join("\n");
}

test("a project session's calls count as the assistant's from the assistant's send on", async () => {
  process.env[ADDRESS_BOOK_ENV] = "1";
  process.env[SPEND_LEDGER_ENV] = "1";
  world = await startWorld({ scenario: "spend", projects: true, spendLedger: true });
  const { chat, dir, alpha } = world;
  writeFileSync(path.join(alpha, ".metaproject", "index.md"), "# Metaproject Index\n");
  chat.notify(KERYX_ACP_EXTENSION_METHODS.assistantDesktopProjects, { projects: [{ path: alpha }] });
  await until(() => {
    const read = readAddressBook(dir);
    return read.ok && read.book.projects.some((entry) => entry.handle === "alpha");
  }, "the daemon to put alpha in the address book", 10_000);

  // The project's session, on a connection of its own that shares only the data folder, first works for the owner.
  session = shellHarness({
    rounds: [textRound("the owner's answer", { inputTokens: 1000, outputTokens: 10 }), textRound("2 tests fail", { inputTokens: 2000, outputTokens: 20 })],
    serverOptions: { dataDir: dir, shellConfigDir: world.configDir },
  });
  await session.initialize();
  const { sessionId: driven } = await session.newSession();
  await driveTurn(session, driven, "what is this repo?");

  const { promptId } = await world.ownerSaysInTelegram("@alpha run the tests and tell me what fails");
  const card = await chat.waitFor((f) => f.method === ACP_CLIENT_METHODS.sessionRequestPermission);
  chat.respond(card.id, { result: { outcome: { outcome: "selected", optionId: "allow_once" } } });
  const send = await chat.waitFor((f) => f.method === KERYX_ACP_EXTENSION_METHODS.assistantSendToProject);
  // Desktop starts the session's turn with the sent text before it answers: those calls are driven too.
  await driveTurn(session, driven, (send.params as unknown as { text: string }).text);
  chat.respond(send.id, { result: { opened: true, sessionId: driven } });
  await world.turnEnded(promptId);

  const report = JSON.parse(await spend(dir, "--json")) as SpendReport;
  expect(report.groups.assistant).toMatchObject({ calls: 2, tokens: { in: 8200, out: 100 } });
  expect(report.groups.driven).toMatchObject({ calls: 1, tokens: { in: 2000, out: 20 } });
  expect(report.groups.own).toMatchObject({ calls: 1, tokens: { in: 1000, out: 10 } });
  expect(report.assistantTotal).toMatchObject({ calls: 3, usd: null, unpricedCalls: 3 });
  expect(report.sessions.find((row) => row.group === "driven")).toMatchObject({ sessionId: driven, projectRoot: session.projectDir });

  const text = await spend(dir, "--by", "session");
  expect(text).toContain("Assistant total: price unknown: 3 calls unpriced (10.2K in, 120 out tokens)");
  expect(text).toContain("sessions it drives: price unknown: 1 call unpriced");
  expect(text).toContain(`${driven} (sessions it drives, ${session.projectDir})`);
}, 30_000);
