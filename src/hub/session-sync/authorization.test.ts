import { describe, expect, test } from "bun:test";
import type { Principal } from "../contracts";
import { canSeeSession, decideSessionAccess, isPersonalWriter, sessionTarget, type Decision, type Refusal, type SessionAction, type SessionTarget } from "./authorization";

const person = (id: string, extra: Partial<Principal> = {}): Principal => ({ id, kind: "human", role: "operator", email: `${id}@example.com`, issuer: "https://issuer.example", subject: id, ...extra });
const owner = person("owner");
const member = person("member");
const operatorToken: Principal = { id: "human:operator", kind: "human", role: "operator" };
const agent: Principal = { id: "agent:connector", kind: "agent", role: "agent" };
const PROJECT = "project-1";

const live = (visibility: "private" | "project"): SessionTarget => ({ kind: "session", ownerId: "owner", visibility, installationId: "one" });
const tombstone: SessionTarget = { kind: "tombstone", ownerId: "owner" };
const decide = (principal: Principal, action: SessionAction, target: SessionTarget, installationId?: string, projectId = PROJECT) =>
  decideSessionAccess({ principal, projectId, action, target, ...(installationId === undefined ? {} : { installationId }) });
const refusal = (status: Refusal["status"], code: Refusal["code"]): Decision => ({ allow: false, status, code });

describe("create", () => {
  test("a per-person reviewer may create and own sessions", () => expect(decide(person("reviewer", { role: "reviewer" }), "create", { kind: "none" })).toEqual({ allow: true }));
  test("a per-person writer is allowed", () => expect(decide(member, "create", { kind: "none" })).toEqual({ allow: true }));
  test.each([
    ["shared operator token", operatorToken],
    ["agent", agent],
    ["read-only person", person("ro", { readOnly: true })],
  ])("%s is refused", (_name, principal) => expect(decide(principal, "create", { kind: "none" })).toEqual(refusal(403, "personal-identity-required")));
});

describe("project scope", () => {
  test("a human principal whose projectIds lacks the project is refused on every action", () => {
    const narrowed = person("owner", { projectIds: ["another-project"] });
    for (const action of ["create", "read", "append", "replace", "context", "visibility", "delete"] as const)
      expect(decide(narrowed, action, live("project"), "one")).toEqual(refusal(403, "project-scope-denied"));
  });
  test("a principal whose projectIds holds the project is judged by the table", () => {
    expect(decide(person("owner", { projectIds: [PROJECT] }), "append", live("private"), "one")).toEqual({ allow: true });
  });
});

describe("a live session", () => {
  test("the owner reads and writes from the origin installation", () => {
    for (const action of ["read", "append", "replace", "context", "visibility", "delete"] as const) expect(decide(owner, action, live("private"), "one")).toEqual({ allow: true });
  });
  test("the owner from another installation may read, change visibility and delete but not upload", () => {
    for (const action of ["append", "replace", "context"] as const) expect(decide(owner, action, live("private"), "two")).toEqual(refusal(403, "not-origin-installation"));
    for (const action of ["read", "visibility", "delete"] as const) expect(decide(owner, action, live("private"), "two")).toEqual({ allow: true });
  });
  test("a missing installation is not the origin installation", () => expect(decide(owner, "append", live("private"))).toEqual(refusal(403, "not-origin-installation")));
  test.each([["member", member], ["shared token", operatorToken], ["agent", agent]])("%s gets 404 on every action for a private session", (_name, principal) => {
    for (const action of ["read", "append", "replace", "context", "visibility", "delete"] as const) expect(decide(principal, action, live("private"), "one")).toEqual(refusal(404, "not-found"));
  });
  test.each([["member", member], ["shared token", operatorToken], ["agent", agent]])("%s reads a shared session and is not its owner", (_name, principal) => {
    expect(decide(principal, "read", live("project"))).toEqual({ allow: true });
    for (const action of ["append", "replace", "context", "visibility", "delete"] as const) expect(decide(principal, action, live("project"), "one")).toEqual(refusal(403, "not-owner"));
  });
  test("a missing session is 404", () => expect(decide(owner, "read", { kind: "none" })).toEqual(refusal(404, "not-found")));
  test("canSeeSession follows ownership and visibility", () => {
    expect(canSeeSession(owner, { ownerId: "owner", visibility: "private" })).toBe(true);
    expect(canSeeSession(member, { ownerId: "owner", visibility: "private" })).toBe(false);
    expect(canSeeSession(member, { ownerId: "owner", visibility: "project" })).toBe(true);
  });
});

describe("a tombstone", () => {
  test("is 410 for its owner on every action except delete, before the installation check", () => {
    for (const action of ["read", "append", "replace", "context", "visibility"] as const) expect(decide(owner, action, tombstone, "two")).toEqual(refusal(410, "session-deleted"));
    expect(decide(owner, "delete", tombstone, "two")).toEqual({ allow: true });
  });
  test("is 404 for everyone else", () => {
    for (const principal of [member, operatorToken, agent])
      for (const action of ["read", "append", "replace", "context", "visibility", "delete"] as const) expect(decide(principal, action, tombstone, "one")).toEqual(refusal(404, "not-found"));
  });
});

test("isPersonalWriter needs issuer and subject", () => {
  expect(isPersonalWriter(owner)).toBe(true);
  expect(isPersonalWriter({ id: "x", kind: "human", role: "operator", subject: "s" })).toBe(false);
  expect(isPersonalWriter({ id: "x", kind: "human", role: "operator", issuer: "i" })).toBe(false);
});

describe("sessionTarget: what a stored lookup is to the table", () => {
  test("nothing found is no target", () => expect(sessionTarget(undefined)).toEqual({ kind: "none" }));
  test("a live session carries its owner, visibility and origin installation, and nothing else", () => {
    const session = { id: "ignored", ownerId: "person-a", visibility: "project" as const, origin: { installationId: "installation-one", machineLabel: "ignored" } };
    expect(sessionTarget({ kind: "session", session })).toEqual({ kind: "session", ownerId: "person-a", visibility: "project", installationId: "installation-one" });
  });
  test("a tombstone carries its owner only", () => {
    expect(sessionTarget({ kind: "tombstone", tombstone: { ownerId: "person-a" } })).toEqual({ kind: "tombstone", ownerId: "person-a" });
  });
  test("a reader is decided from the lookup the way the library decides it", () => {
    const lookup = (visibility: "private" | "project") => ({ kind: "session" as const, session: { ownerId: owner.id, visibility, origin: { installationId: "installation-one" } } });
    const reads = (principal: Principal, found: Parameters<typeof sessionTarget>[0]): boolean =>
      decideSessionAccess({ principal, projectId: PROJECT, action: "read", target: sessionTarget(found) }).allow;
    expect(reads(owner, lookup("private"))).toBe(true);
    expect(reads(member, lookup("private"))).toBe(false);
    expect(reads(member, lookup("project"))).toBe(true);
    expect(reads(operatorToken, lookup("project"))).toBe(true);
    expect(reads(operatorToken, lookup("private"))).toBe(false);
    expect(reads(person("elsewhere", { projectIds: ["project-2"] }), lookup("project"))).toBe(false);
    expect(reads(owner, { kind: "tombstone", tombstone: { ownerId: owner.id } })).toBe(false);
    expect(reads(owner, undefined)).toBe(false);
  });
});
