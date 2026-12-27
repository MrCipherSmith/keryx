import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  lineDigest,
  SESSION_SYNC_ERROR_CODES,
  type SessionSyncErrorCode,
  syncedSessionArchivePath,
  syncedSessionAppendPath,
  syncedSessionPath,
  syncedSessionsListPath,
} from "./contract";
import * as contract from "./contract";
import { REFUSAL_CODES, type Refusal } from "./authorization";
import * as wire from "./wire";

/** Every module specifier a source file imports or re-exports from, statically or dynamically. */
function specifiersOf(file: string): string[] {
  const source = readFileSync(new URL(file, import.meta.url), "utf8");
  const from = [...source.matchAll(/(?:^|\n)\s*(?:import|export)\b[^;]*?\bfrom\s+["']([^"']+)["']/g)].map((match) => match[1]!);
  const bare = [...source.matchAll(/(?:^|\n)\s*import\s+["']([^"']+)["']/g)].map((match) => match[1]!);
  const dynamic = [...source.matchAll(/\bimport\s*\(\s*["']([^"']+)["']/g)].map((match) => match[1]!);
  return [...from, ...bare, ...dynamic].sort();
}

describe("contract module imports", () => {
  it("the wire module imports nothing, so a browser bundle can take its values", () => {
    expect(specifiersOf("./wire.ts")).toEqual([]);
  });

  it("the digest module imports node:crypto and the wire module only", () => {
    expect(specifiersOf("./digest.ts")).toEqual(["./wire", "node:crypto"]);
  });

  it("the contract module is the two of them and nothing of its own", () => {
    expect(specifiersOf("./contract.ts")).toEqual(["./digest", "./wire"]);
    for (const [name, value] of Object.entries(wire)) expect([name, (contract as Record<string, unknown>)[name]]).toEqual([name, value]);
    expect(contract.lineDigest).toBe(lineDigest);
  });
});

describe("route builders and error codes", () => {
  it("url-encodes the project and session ids", () => {
    expect(syncedSessionPath("p/1", "s 2")).toBe("/hub/v1/projects/p%2F1/synced-sessions/s%202");
    expect(syncedSessionAppendPath("p", "s")).toBe("/hub/v1/projects/p/synced-sessions/s/append");
    expect(syncedSessionArchivePath("p", "s", { fromSeq: 5, limit: 100 })).toBe(
      "/hub/v1/projects/p/synced-sessions/s/archive?fromSeq=5&limit=100",
    );
    expect(syncedSessionArchivePath("p", "s")).toBe("/hub/v1/projects/p/synced-sessions/s/archive");
    expect(syncedSessionsListPath("p")).toBe("/hub/v1/projects/p/synced-sessions");
    expect(syncedSessionsListPath("p", { limit: 50, cursor: "a+b/c=" })).toBe("/hub/v1/projects/p/synced-sessions?limit=50&cursor=a%2Bb%2Fc%3D");
  });

  it("lists each error code once", () => {
    expect(new Set(SESSION_SYNC_ERROR_CODES).size).toBe(SESSION_SYNC_ERROR_CODES.length);
  });

  const listed = new Set<string>(SESSION_SYNC_ERROR_CODES);

  // A scan of source text: it sees the calls written as `fail(<status>, "<code>"` and `refuse(<status>, "<code>"`,
  // which is how these modules answer every code but the authorization table's. A code answered another way
  // is not seen here; the two tests below cover the two other ways that exist.
  it("holds every code the session-sync route modules answer with a literal", () => {
    const directory = new URL(".", import.meta.url).pathname;
    const sources = readdirSync(directory).filter((name) => name.endsWith(".ts") && !name.includes(".test"));
    expect(sources).toContain("http.ts");
    const answered = new Set<string>();
    for (const name of sources) {
      for (const match of readFileSync(join(directory, name), "utf8").matchAll(/\b(?:fail|refuse)\(\s*\d{3},\s*"([a-z-]+)"/g)) answered.add(match[1]!);
    }
    expect(answered.size).toBeGreaterThan(10);
    expect([...answered].filter((code) => !listed.has(code))).toEqual([]);
  });

  it("holds every code of the authorization table, which the routes answer through a variable", () => {
    // By type: a code added to the table and not to the list does not compile.
    const everyRefusalIsListed: Refusal["code"] extends SessionSyncErrorCode ? true : never = true;
    expect(everyRefusalIsListed).toBe(true);
    expect(REFUSAL_CODES.filter((code) => !listed.has(code))).toEqual([]);
    const http = readFileSync(new URL("./http.ts", import.meta.url), "utf8");
    expect(http).toContain("refuse(decision.status, decision.code,");
  });

  it("holds the general codes of the modules a request passes before it reaches these routes", () => {
    // The body-read timer and the queue (mutation-queue.ts) and the sign-in check (cloudflare-access.ts): every
    // code they answer can reach a session-sync client. server.ts answers the codes of every Hub route, so only
    // the ones on the way to these routes are named.
    const hub = new URL("..", import.meta.url).pathname;
    const passed = new Set<string>(["invalid-path", "unauthorized", "origin-denied"]);
    for (const name of ["mutation-queue.ts", "cloudflare-access.ts"]) {
      const found = [...readFileSync(join(hub, name), "utf8").matchAll(/\b(?:fail|HubFailure)\(\s*\d{3},\s*["']([a-z-]+)["']/g)].map((match) => match[1]!);
      expect([name, found.length > 0]).toEqual([name, true]);
      for (const code of found) passed.add(code);
    }
    expect([...passed].filter((code) => !listed.has(code))).toEqual([]);
    const server = readFileSync(join(hub, "server.ts"), "utf8");
    for (const code of ["invalid-path", "unauthorized", "origin-denied"]) expect([code, server.includes(`"${code}"`) || server.includes(`'${code}'`)]).toEqual([code, true]);
  });
});
