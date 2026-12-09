import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { hubSessionLink, hubSessionLinkOf } from "./hub-link";
import { writeSessionSyncState, writeSessionSyncStop } from "./state";

// Identifiers shaped like the ones a Hub mints (random UUIDs), so a link that only survives
// with short made-up ids cannot pass here.
const PROJECT = "3f2b8c1e-9a4d-4e7b-8c21-5d6f7a8b9c0d";
const SESSION = "b7e1c2d3-4f5a-4b6c-9d7e-8f9a0b1c2d3e";
const copy = (hubUrl: string) => ({ hubUrl, hubProjectId: PROJECT, hubSessionId: SESSION });
const QUERY = `?project=${PROJECT}&view=library&synced=${SESSION}`;

describe("hubSessionLink", () => {
  test("a stored copy gives the library address of that session", () => {
    expect(hubSessionLink(copy("https://hub.example.test"))).toBe(`https://hub.example.test/${QUERY}`);
  });

  test("the address holds exactly the keys project, view and synced, in that order", () => {
    const link = hubSessionLink(copy("https://hub.example.test"));
    const url = new URL(link as string);
    expect([...url.searchParams.entries()]).toEqual([["project", PROJECT], ["view", "library"], ["synced", SESSION]]);
    expect(url.username + url.password + url.hash).toBe("");
  });

  test("a trailing slash on the Hub address changes nothing", () => {
    expect(hubSessionLink(copy("https://hub.example.test/"))).toBe(`https://hub.example.test/${QUERY}`);
  });

  test("a Hub served under a path prefix keeps its path, with or without a trailing slash", () => {
    expect(hubSessionLink(copy("https://example.test/team/hub"))).toBe(`https://example.test/team/hub/${QUERY}`);
    expect(hubSessionLink(copy("https://example.test/team/hub/"))).toBe(`https://example.test/team/hub/${QUERY}`);
  });

  test("a plain http Hub with a port is linked as it is", () => {
    expect(hubSessionLink(copy("http://127.0.0.1:8787"))).toBe(`http://127.0.0.1:8787/${QUERY}`);
  });

  test("no stored copy gives no link", () => {
    expect(hubSessionLink(undefined)).toBeUndefined();
  });

  test.each([
    ["user info", "https://user:secret@hub.example.test"],
    ["a user name alone", "https://user@hub.example.test"],
    ["a password alone", "https://:secret@hub.example.test"],
    ["a query", "https://hub.example.test/?token=abc"],
    ["an empty query", "https://hub.example.test/?"],
    ["a fragment", "https://hub.example.test/#section"],
    ["an empty fragment", "https://hub.example.test/#"],
    ["a scheme other than http(s)", "ftp://hub.example.test"],
    ["a script scheme", "javascript:alert(1)"],
    ["an address that does not parse", "not an address"],
    ["an empty address", ""],
  ])("a Hub address with %s gives no link", (_what, hubUrl) => {
    expect(hubSessionLink(copy(hubUrl))).toBeUndefined();
  });

  test("an empty project or session identifier gives no link", () => {
    expect(hubSessionLink({ hubUrl: "https://hub.example.test", hubProjectId: "", hubSessionId: SESSION })).toBeUndefined();
    expect(hubSessionLink({ hubUrl: "https://hub.example.test", hubProjectId: PROJECT, hubSessionId: "" })).toBeUndefined();
  });

  test("an identifier cannot add a key or a fragment to the address", () => {
    const link = hubSessionLink({ hubUrl: "https://hub.example.test", hubProjectId: "p&token=x#frag", hubSessionId: SESSION });
    const url = new URL(link as string);
    expect([...url.searchParams.keys()]).toEqual(["project", "view", "synced"]);
    expect(url.searchParams.get("project")).toBe("p&token=x#frag");
    expect(url.hash).toBe("");
  });
});

describe("hubSessionLinkOf", () => {
  let dir: string;
  const counters = { generation: 1, seq: 4, contextVersion: 1, prefixDigest: "digest" };
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "keryx-hub-link-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  test("a session whose sync state names a stored copy is linked", () => {
    writeSessionSyncState(dir, { ...copy("https://hub.example.test"), ...counters });
    expect(hubSessionLinkOf(dir)).toBe(`https://hub.example.test/${QUERY}`);
  });

  test("a session with no sync state has no link", () => {
    expect(hubSessionLinkOf(dir)).toBeUndefined();
  });

  test("a session whose copy the Hub deleted has no link", () => {
    writeSessionSyncState(dir, { ...copy("https://hub.example.test"), ...counters });
    writeSessionSyncStop(dir, { code: "session-deleted", message: "gone" });
    expect(hubSessionLinkOf(dir)).toBeUndefined();
  });

  test("a directory that does not exist has no link and does not throw", () => {
    expect(hubSessionLinkOf(path.join(dir, "missing"))).toBeUndefined();
  });
});
