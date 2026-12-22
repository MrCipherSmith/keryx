// ADR-0005 slice 2: `@project` mentions are found and resolved in code, and keryx's note says what the chat may do.

import { describe, expect, test } from "bun:test";
import type { AddressBookEntry } from "./address-book";
import { MENTIONS_MAX, findMentions, mentionNote, resolveMention } from "./mentions";

const entry = (handle: string, folder: string, name = handle.split("/").at(-1) ?? handle): AddressBookEntry => ({
  handle,
  name,
  path: folder,
  sources: ["registry"],
});

const BOOK = [entry("alpha", "/work/alpha"), entry("one/app", "/one/app"), entry("two/app", "/two/app"), entry("goodea/keryx", "/goodea/keryx")];

describe("findMentions", () => {
  test("handles at the start, after spaces and punctuation; lowercased, trailing punctuation dropped, each once", () => {
    expect(findMentions("@Alpha, ask @one/app. Then (@alpha) and @goodea/keryx!")).toEqual(["alpha", "one/app", "goodea/keryx"]);
  });

  test("an e-mail address, a path and a word with @ inside are not mentions", () => {
    expect(findMentions("mail me at owner@example.com, see ./docs/@alpha and a@b")).toEqual([]);
    expect(findMentions("@ alone, @-dash, @/slash")).toEqual([]);
  });

  test("at most MENTIONS_MAX are taken", () => {
    const text = Array.from({ length: MENTIONS_MAX + 3 }, (_, i) => `@p${i}`).join(" ");
    expect(findMentions(text)).toHaveLength(MENTIONS_MAX);
  });
});

describe("resolveMention", () => {
  test("an exact handle names its project; a unique last segment names the qualified one", () => {
    expect(resolveMention("alpha", BOOK)).toMatchObject({ kind: "project", entry: { path: "/work/alpha" } });
    expect(resolveMention("keryx", BOOK)).toMatchObject({ kind: "project", entry: { handle: "goodea/keryx" } });
    expect(resolveMention("ONE/APP", BOOK)).toMatchObject({ kind: "project", entry: { path: "/one/app" } });
  });

  test("a bare handle two qualified handles end in is ambiguous; one nothing ends in is unknown", () => {
    const app = resolveMention("app", BOOK);
    expect(app.kind).toBe("ambiguous");
    if (app.kind === "ambiguous") expect(app.candidates.map((candidate) => candidate.handle)).toEqual(["one/app", "two/app"]);
    expect(resolveMention("bob", BOOK)).toEqual({ handle: "bob", kind: "unknown" });
  });
});

describe("mentionNote", () => {
  const resolve = (...handles: string[]) => handles.map((handle) => resolveMention(handle, BOOK));

  test("no mentions: no note", () => {
    expect(mentionNote({ resolutions: [], liveSessions: () => [], canSend: true })).toBeUndefined();
  });

  test("a project with a live session: send it there; keryx's words, not the operator's", () => {
    const note = mentionNote({ resolutions: resolve("alpha"), liveSessions: () => [{ sessionId: "s1", source: "lease" }], canSend: true }) ?? "";
    expect(note).toStartWith("[project mentions]");
    expect(note).toContain("not the operator's words");
    expect(note).toContain("1 live session (s1 via lease)");
    expect(note).toContain('project_session_send (project: "@alpha")');
    expect(note).not.toContain("newSession");
  });

  test("no live session: read-only through keryx_query, anything else through the new-session card", () => {
    const note = mentionNote({ resolutions: resolve("keryx"), liveSessions: () => [], canSend: true }) ?? "";
    expect(note).toContain("no live session");
    expect(note).toContain("keryx_query");
    expect(note).toContain('project "@goodea/keryx" and newSession: true');
    expect(note).toContain("Open a new session in @goodea/keryx and send this?");
  });

  test("ambiguous and unknown handles: ask which one; an unknown may be a person", () => {
    const note = mentionNote({ resolutions: resolve("app", "bob"), liveSessions: () => [], canSend: true }) ?? "";
    expect(note).toContain("@app names more than one project: @one/app (/one/app), @two/app (/two/app)");
    expect(note).toContain("Ask the operator which one");
    expect(note).toContain("@bob is not in the address book");
    expect(note).toContain("person or a bot");
  });

  test("a client that cannot send: no send or new-session offer, and the note says Desktop is not attached", () => {
    const note = mentionNote({ resolutions: resolve("alpha"), liveSessions: () => [{ sessionId: "s1", source: "lease" }], canSend: false }) ?? "";
    expect(note).not.toContain("project_session_send");
    expect(note).toContain("Keryx Desktop is not attached");
  });

  test("a project's name and path are shown sanitized", () => {
    const odd = [entry("odd", "/work/o\u001bdd", "o\u0007dd")];
    const note = mentionNote({ resolutions: [resolveMention("odd", odd)], liveSessions: () => [], canSend: false }) ?? "";
    expect(note).not.toContain("\u001b");
    expect(note).not.toContain("\u0007");
  });
});
