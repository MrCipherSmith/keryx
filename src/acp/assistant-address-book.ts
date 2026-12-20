// The assistant tools' projects with the address book folded in (ADR-0005, `KERYX_ASSISTANT_ADDRESS_BOOK=1`).
//
// A row the book also holds takes its `handle`, so `projects_list` shows it and a send or a `keryx_query` can name the
// project as `@handle`. A project only the book holds (found through the session registry or a configured root) is
// added as its own row, marked `addressBook`, so the tools offer every project the owner can mention.

import path from "node:path";
import type { AddressBook } from "../assistant/address-book";
import type { AssistantProject } from "./assistant-project-refresh";

export function withAddressBook(rows: readonly AssistantProject[], book: AddressBook | undefined): AssistantProject[] {
  if (book === undefined) return [...rows];
  const byPath = new Map(book.projects.map((entry) => [path.resolve(entry.path), entry]));
  const used = new Set<string>();
  const out = rows.map((row): AssistantProject => {
    const key = path.resolve(row.path);
    const entry = byPath.get(key);
    if (entry === undefined) return row;
    used.add(key);
    return { ...row, handle: entry.handle };
  });
  for (const [key, entry] of byPath) {
    if (used.has(key)) continue;
    out.push({
      path: entry.path,
      displayName: entry.name,
      registered: false,
      desktop: false,
      handle: entry.handle,
      addressBook: true,
      ...(entry.stale === true ? { stale: true as const } : { initialized: true }),
    });
  }
  return out;
}
