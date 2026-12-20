// Scenario (ADR-0005, slice 1): the assistant's project address book. Desktop states its projects to the chat; the
// daemon notices the stored list changed and rebuilds the book on its own; the chat's projects_list then shows each
// project's @handle, two projects named alike get their parent folder in the handle, a folder that is not a keryx
// project is left out, and `keryx assistant projects --json` prints the same book.

import { afterEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { KERYX_ACP_EXTENSION_METHODS } from "../../../src/acp/profile";
import { callsOf } from "../../../src/acp/shell-profile.test-helpers";
import { ADDRESS_BOOK_ENV, readAddressBook, type AddressBook } from "../../../src/assistant/address-book";
import { assistantCommand } from "../../../src/commands/assistant";
import { until } from "../../../src/remote/remote.test-helpers";
import { startWorld, type World } from "./harness";

let world: World | undefined;
const flagBefore = process.env[ADDRESS_BOOK_ENV];
afterEach(async () => {
  try {
    await world?.stop();
  } finally {
    // Restored even when stop() throws (a drifted recording), so the flag never leaks into the next scenario file.
    world = undefined;
    if (flagBefore === undefined) delete process.env[ADDRESS_BOOK_ENV];
    else process.env[ADDRESS_BOOK_ENV] = flagBefore;
  }
});

function keryxProject(folder: string): string {
  mkdirSync(path.join(folder, ".metaproject"), { recursive: true });
  writeFileSync(path.join(folder, ".metaproject", "index.md"), "# Metaproject Index\n");
  return folder;
}

async function projectsJson(dir: string): Promise<AddressBook> {
  const printed: string[] = [];
  const realLog = console.log;
  console.log = (...parts: unknown[]): void => {
    printed.push(parts.map(String).join(" "));
  };
  try {
    await assistantCommand(["projects", "--json", "--dir", dir]);
  } finally {
    console.log = realLog;
  }
  return JSON.parse(printed.join("\n")) as AddressBook;
}

test("Desktop's projects reach the daemon's address book, and the chat lists them by @handle", async () => {
  process.env[ADDRESS_BOOK_ENV] = "1";
  world = await startWorld({ scenario: "address-book" });
  const { chat, base, dir } = world;
  const alpha = keryxProject(world.alpha);
  const one = keryxProject(path.join(base, "one", "app"));
  const two = keryxProject(path.join(base, "two", "app"));
  const notes = path.join(base, "notes");
  mkdirSync(notes);

  chat.notify(KERYX_ACP_EXTENSION_METHODS.assistantDesktopProjects, { projects: [{ path: alpha }, { path: one }, { path: two }, { path: notes }] });
  await until(() => {
    const read = readAddressBook(dir);
    return read.ok && read.book.projects.length === 3;
  }, "the daemon to rebuild the address book from Desktop's list", 10_000);

  const asked = await world.ownerSaysInTelegram("which projects can I write to?");
  await world.turnEnded(asked.promptId);
  const listed = callsOf(chat.frames, "projects_list").updates.find((update) => update.status === "completed");
  const rows = (JSON.parse(String(listed?.rawOutput ?? "{}")) as { projects: { path: string; handle?: string }[] }).projects;
  expect(Object.fromEntries(rows.map((row) => [row.path, row.handle]))).toEqual({
    [alpha]: "alpha",
    [one]: "one/app",
    [two]: "two/app",
    [notes]: undefined,
  });
  expect(world.chatReply()).toContain("@one/app");

  const book = await projectsJson(dir);
  expect(book.projects.map((entry) => [entry.handle, entry.sources])).toEqual([
    ["alpha", ["desktop"]],
    ["one/app", ["desktop"]],
    ["two/app", ["desktop"]],
  ]);
  expect(book.skipped).toBe(1);
}, 30_000);
