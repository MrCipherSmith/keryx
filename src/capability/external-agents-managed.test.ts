// `externalAgents.managed` (keryx-external-child-channel specification §4):
// defaults, parsing and validation.

import { describe, expect, test } from "bun:test";
import {
  EXTERNAL_AGENTS_DEFAULTS,
  MANAGED_CHILDREN_DEFAULTS,
  managedChildrenConfig,
  managedChildrenConfigProblems,
  parseExternalAgentsConfig,
  parseManagedChildrenConfig,
  isManagedPrepareStep,
  MANAGED_PREPARE_STEPS,
  type ManagedChildrenConfig,
} from "./external-agents";
import { PREPARE_STEPS } from "../worktree/prepare";

describe("defaults", () => {
  test("are the values of specification §4", () => {
    expect(MANAGED_CHILDREN_DEFAULTS).toEqual({
      enabled: true,
      isolation: "worktree",
      maxChildren: 10,
      maxQueuedPerChild: 3,
      approvalTimeoutMs: 600_000,
      prepare: ["env", "indexes:memory"],
      escalation: { maxAutoTurns: 10, noChangeTurns: 2, blockedTurns: 2, permissionDenials: 3, repairAttempts: 1 },
    });
  });

  test("an absent block, or no externalAgents at all, gives the defaults", () => {
    expect(parseExternalAgentsConfig({ enabled: true }).managed).toEqual(MANAGED_CHILDREN_DEFAULTS);
    expect(parseExternalAgentsConfig(undefined).managed).toEqual(MANAGED_CHILDREN_DEFAULTS);
    expect(EXTERNAL_AGENTS_DEFAULTS.managed).toBe(MANAGED_CHILDREN_DEFAULTS);
  });

  test("a config built without the block reads as the defaults", () => {
    const { managed: _omitted, ...withoutManaged } = EXTERNAL_AGENTS_DEFAULTS;
    expect(managedChildrenConfig(withoutManaged)).toBe(MANAGED_CHILDREN_DEFAULTS);
  });
});

describe("parsing", () => {
  test("takes every valid value as written", () => {
    const raw: ManagedChildrenConfig = {
      enabled: false,
      isolation: "shared",
      maxChildren: 4,
      maxQueuedPerChild: 0,
      approvalTimeoutMs: 30_000,
      prepare: ["env", "deps", "indexes:memory", "indexes:gdgraph"],
      escalation: { maxAutoTurns: 25, noChangeTurns: 5, blockedTurns: 4, permissionDenials: 1, repairAttempts: 0 },
    };
    expect(parseExternalAgentsConfig({ managed: raw }).managed).toEqual(raw);
    expect(managedChildrenConfigProblems(raw)).toEqual([]);
  });

  test("enabled is false only for the literal false", () => {
    expect(parseManagedChildrenConfig({ enabled: "false" }).enabled).toBe(true);
    expect(parseManagedChildrenConfig({ enabled: 0 }).enabled).toBe(true);
    expect(parseManagedChildrenConfig({ enabled: false }).enabled).toBe(false);
  });

  test("isolation is shared only for the literal \"shared\"", () => {
    expect(parseManagedChildrenConfig({ isolation: "SHARED" }).isolation).toBe("worktree");
    expect(parseManagedChildrenConfig({ isolation: "none" }).isolation).toBe("worktree");
  });

  test("an out-of-range or non-integer number falls back to its default, and one bad key does not move the others", () => {
    const parsed = parseManagedChildrenConfig({
      maxChildren: 0,
      maxQueuedPerChild: 2.5,
      approvalTimeoutMs: 10,
      prepare: ["env", "install-everything"],
      escalation: { maxAutoTurns: 0, noChangeTurns: -1, blockedTurns: 0, permissionDenials: "3", repairAttempts: 9 },
    });
    expect(parsed).toEqual(MANAGED_CHILDREN_DEFAULTS);
    expect(parseManagedChildrenConfig({ maxChildren: 0, maxQueuedPerChild: 7 }).maxQueuedPerChild).toBe(7);
  });

  test("a block of the wrong shape gives the defaults", () => {
    for (const raw of [null, "on", [1], 3]) expect(parseManagedChildrenConfig(raw)).toEqual(MANAGED_CHILDREN_DEFAULTS);
    expect(parseManagedChildrenConfig({ escalation: "strict" }).escalation).toEqual(MANAGED_CHILDREN_DEFAULTS.escalation);
  });
});

describe("prepare", () => {
  test("names the worktree mechanism's own steps", () => {
    expect([...MANAGED_PREPARE_STEPS]).toEqual([...PREPARE_STEPS]);
  });

  test("a step, or indexes:<name>; anything else is not a step", () => {
    for (const ok of ["env", "deps", "ports", "indexes", "indexes:memory", "indexes:code-graph"]) expect(isManagedPrepareStep(ok)).toBe(true);
    for (const bad of ["", "ENV", "env:x", "indexes:", "indexes:Memory", "npm install", 3]) expect(isManagedPrepareStep(bad)).toBe(false);
  });

  test("an empty list is valid and runs no step; a repeated step is kept once", () => {
    expect(parseManagedChildrenConfig({ prepare: [] }).prepare).toEqual([]);
    expect(parseManagedChildrenConfig({ prepare: ["env", "deps", "env"] }).prepare).toEqual(["env", "deps"]);
  });

  test("one bad entry rejects the list and is named", () => {
    expect(parseManagedChildrenConfig({ prepare: ["env", "rm -rf"] }).prepare).toEqual(MANAGED_CHILDREN_DEFAULTS.prepare);
    expect(managedChildrenConfigProblems({ prepare: "env" })).toEqual([
      "externalAgents.managed.prepare: expected a list of steps (metaproject, env, deps, ports, indexes, or indexes:<name>); the default (env, indexes:memory) applies",
    ]);
  });
});

describe("validation", () => {
  test("names every key that was not taken as written", () => {
    expect(
      managedChildrenConfigProblems({
        enabled: "yes",
        isolation: "none",
        maxChildren: 0,
        colour: "blue",
        escalation: { noChangeTurns: 0, blockedTurns: 0, repairAttempts: 6, everyTurn: true },
      }),
    ).toEqual([
      "externalAgents.managed.colour: unknown key; ignored",
      "externalAgents.managed.enabled: expected true or false; the default (true) applies",
      'externalAgents.managed.isolation: expected "worktree" or "shared"; "worktree" applies',
      "externalAgents.managed.maxChildren: expected an integer in 1..50; the default (10) applies",
      "externalAgents.managed.escalation.everyTurn: unknown key; ignored",
      "externalAgents.managed.escalation.noChangeTurns: expected an integer in 1..100; the default (2) applies",
      "externalAgents.managed.escalation.blockedTurns: expected an integer in 1..100; the default (2) applies",
      "externalAgents.managed.escalation.repairAttempts: expected an integer in 0..5; the default (1) applies",
    ]);
  });

  test("an absent block has no problem; a block of the wrong shape has one", () => {
    expect(managedChildrenConfigProblems(undefined)).toEqual([]);
    expect(managedChildrenConfigProblems("on")).toEqual(["externalAgents.managed: expected an object; the defaults apply"]);
    expect(managedChildrenConfigProblems({ escalation: 1 })).toEqual(["externalAgents.managed.escalation: expected an object; the defaults apply"]);
  });
});
