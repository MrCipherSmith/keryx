// ADR-0005 slice 2: the assistant tools' projects take the address book's handles, and gain the projects only it holds.

import { describe, expect, test } from "bun:test";
import type { AddressBook } from "../assistant/address-book";
import { withAddressBook } from "./assistant-address-book";
import type { AssistantProject } from "./assistant-project-refresh";

const row = (name: string, folder: string): AssistantProject => ({ path: folder, displayName: name, registered: true, desktop: false });

const book: AddressBook = {
  schemaVersion: 1,
  refreshedAt: "2026-12-20T00:00:00.000Z",
  projects: [
    { handle: "alpha", name: "alpha", path: "/work/alpha", sources: ["registry"] },
    { handle: "notes", name: "notes", path: "/work/notes", sources: ["sessions"] },
    { handle: "gone", name: "gone", path: "/net/gone", sources: ["root"], stale: true },
  ],
  skipped: 0,
  warnings: [],
};

describe("withAddressBook", () => {
  test("no book: the rows unchanged", () => {
    expect(withAddressBook([row("alpha", "/work/alpha")], undefined)).toEqual([row("alpha", "/work/alpha")]);
  });

  test("a row in the book takes its handle; book-only projects are added and marked; a stale one stays stale", () => {
    const out = withAddressBook([row("alpha", "/work/alpha/"), row("vfe", "/work/vfe")], book);
    expect(out.map((entry) => [entry.path, entry.handle, entry.addressBook, entry.stale, entry.initialized])).toEqual([
      ["/work/alpha/", "alpha", undefined, undefined, undefined],
      ["/work/vfe", undefined, undefined, undefined, undefined],
      ["/work/notes", "notes", true, undefined, true],
      ["/net/gone", "gone", true, true, undefined],
    ]);
  });
});
