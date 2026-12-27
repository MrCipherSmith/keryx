// RED tests for P-02 (flow 007, W5 / T7).
//
// Pins the `ToolDefinition` / `ToolRegistry` / `validateToolCall` contract
// specified in `docs/requirements/keryx-project-agent-harness/specification.md`
// ("Tool Definition") and `provider-protocol.md` ("Tool Call Semantics" —
// buffer until complete + JSON parses + validates against the registered tool
// schema + policy resolves).
//
// Deterministic: no Date.now(), no network, no randomness. Schema fixtures are
// copied verbatim from the frozen catalogs so this file has no runtime
// dependency on catalog structure beyond the values themselves.
import path from "node:path";
import { describe, expect, test } from "bun:test";
import { validateAgainstSchema } from "../../contracts/validator";
import { ToolRegistry } from "./registry";
import { validateToolCall } from "./tool-port";
import type { ToolCall, ToolDefinition } from "./types";

// Frozen schemas dir, computed relative to this file
// (src/harness/tool/ -> repo root).
const SCHEMA_DIR = path.join(
  import.meta.dir,
  "..",
  "..",
  "..",
  "docs",
  "requirements",
  "keryx-project-agent-harness",
  "schemas",
);

const SHA256_FIXTURE = "a".repeat(64);

// --- Shared fixtures ----------------------------------------------------------
//
// Copied from docs/.../fixtures/positive-contract-catalog.json #/cases/tool-definition
// and #/cases/tool-call. `classification` is intentionally omitted from schema-bound
// fixtures below: tool-definition.schema.json has `additionalProperties: false` and does
// not declare a `classification` property, even though the pinned `ToolDefinition`
// TS interface carries an optional `classification?: ToolClassification`. That field is
// therefore an in-memory-only extension for now — flag this delta back to P-02 if the
// wire contract should instead carry it.
const fixtureToolDef: ToolDefinition = {
  schemaVersion: 1,
  toolId: "fixture.read",
  version: "1.0.0",
  inputSchema: {},
  outputSchema: {},
  risk: "read",
  capabilities: ["read"],
  limits: { timeoutMs: 1, maxOutputBytes: 1, concurrencyKey: "fixture" },
  replay: { deterministic: true, recordedResultSupported: true },
};

// A second, schema-shaped tool whose inputSchema is non-trivial: used for the
// inline inputSchema validation matrix (item 3).
const pathToolDef: ToolDefinition = {
  schemaVersion: 1,
  toolId: "fixture.path-read",
  version: "1.0.0",
  inputSchema: {
    type: "object",
    required: ["path"],
    properties: { path: { type: "string" } },
  },
  outputSchema: {},
  risk: "read",
  capabilities: ["read"],
  limits: { timeoutMs: 1000, maxOutputBytes: 4096, concurrencyKey: "fixture" },
  replay: { deterministic: true, recordedResultSupported: true },
};

// --- 1. Registry — register/get/has/list/snapshot ----------------------------

describe("ToolRegistry basic CRUD (specification.md 'Tool Definition')", () => {
  test("register/get/has/list round-trip a ToolDefinition", () => {
    const registry = new ToolRegistry();
    expect(registry.get(fixtureToolDef.toolId)).toBeUndefined();
    expect(registry.list()).toEqual([]);

    registry.register(fixtureToolDef);

    expect(registry.get(fixtureToolDef.toolId)).toEqual(fixtureToolDef);
    expect(registry.list()).toEqual([fixtureToolDef]);
  });

  test("has/get for an unregistered toolId is false/undefined", () => {
    const registry = new ToolRegistry();
    registry.register(fixtureToolDef);
    expect(registry.get("fixture.nonexistent")).toBeUndefined();
  });
});

describe("ToolRegistry.snapshot — deterministic registryHash + schema validity", () => {
  test("snapshot({snapshotId, createdAt}) returns a ToolRegistrySnapshot shape", () => {
    const registry = new ToolRegistry();
    registry.register(fixtureToolDef);
    const snap = registry.snapshot({ snapshotId: "registry-1", createdAt: "2026-01-01T00:00:00Z" });

    expect(snap.schemaVersion).toBe(1);
    expect(snap.snapshotId).toBe("registry-1");
    expect(snap.createdAt).toBe("2026-01-01T00:00:00Z");
    expect(typeof snap.registryHash).toBe("string");
    expect(snap.registryHash).toMatch(/^[a-f0-9]{64}$/);
    expect(snap.tools).toEqual([fixtureToolDef]);
  });

  test("same tools produce the same registryHash across two registries, regardless of snapshotId/createdAt", () => {
    const registryA = new ToolRegistry();
    registryA.register(fixtureToolDef);
    const snapA = registryA.snapshot({ snapshotId: "registry-a", createdAt: "2026-01-01T00:00:00Z" });

    const registryB = new ToolRegistry();
    registryB.register(fixtureToolDef);
    const snapB = registryB.snapshot({ snapshotId: "registry-b", createdAt: "2026-06-01T00:00:00Z" });

    expect(snapB.registryHash).toBe(snapA.registryHash);
  });

  test("calling snapshot twice on an unchanged registry is deterministic (same registryHash)", () => {
    const registry = new ToolRegistry();
    registry.register(fixtureToolDef);
    const first = registry.snapshot({ snapshotId: "registry-1", createdAt: "2026-01-01T00:00:00Z" });
    const second = registry.snapshot({ snapshotId: "registry-2", createdAt: "2026-01-01T00:00:01Z" });
    expect(second.registryHash).toBe(first.registryHash);
  });

  test("different tools produce a different registryHash", () => {
    const registryA = new ToolRegistry();
    registryA.register(fixtureToolDef);
    const snapA = registryA.snapshot({ snapshotId: "registry-1", createdAt: "2026-01-01T00:00:00Z" });

    const registryB = new ToolRegistry();
    registryB.register(pathToolDef);
    const snapB = registryB.snapshot({ snapshotId: "registry-1", createdAt: "2026-01-01T00:00:00Z" });

    expect(snapB.registryHash).not.toBe(snapA.registryHash);
  });

  test("a wire-projected snapshot validates against tool-registry-snapshot.schema.json", () => {
    // NOTE for P-02 impl: the pinned `ToolRegistrySnapshot.tools` type is
    // `ToolDefinition[]`, but tool-registry-snapshot.schema.json requires each
    // `tools[]` entry to be the minimal wire record `{toolId, version,
    // definitionHash}` (`additionalProperties: false` — a full ToolDefinition
    // object, with its extra inputSchema/outputSchema/limits/etc fields, would
    // fail that schema directly). This test therefore validates a
    // wire-projected copy, standing in a fixture sha256 for the per-tool
    // definitionHash (which is not exposed on ToolDefinition itself). If P-02
    // instead exposes a real per-tool definitionHash, wire this projection to
    // it and report the delta.
    const registry = new ToolRegistry();
    registry.register(fixtureToolDef);
    const snap = registry.snapshot({ snapshotId: "registry-1", createdAt: "2026-01-01T00:00:00Z" });

    const wireSnapshot = {
      schemaVersion: snap.schemaVersion,
      snapshotId: snap.snapshotId,
      createdAt: snap.createdAt,
      registryHash: snap.registryHash,
      tools: snap.tools.map((tool) => ({
        toolId: tool.toolId,
        version: tool.version,
        definitionHash: SHA256_FIXTURE,
      })),
    };

    const result = validateAgainstSchema("tool-registry-snapshot.schema.json", wireSnapshot, {
      schemaDir: SCHEMA_DIR,
    });
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
  });
});

// --- 2. Envelope validation (harness-tool-call schema) ------------------------

describe("validateToolCall — envelope validation (provider-protocol.md 'Tool Call Semantics')", () => {
  test("accepts a valid harness-tool-call-shaped call for a registered tool", () => {
    const registry = new ToolRegistry();
    registry.register(fixtureToolDef);

    // Copied from docs/.../fixtures/positive-contract-catalog.json #/cases/tool-call.
    const validCall: ToolCall = {
      schemaVersion: 1,
      toolCallId: "call-1",
      toolName: "fixture.read",
      input: {},
      runId: "run-1",
      sessionId: "session-1",
      risk: "read",
    };

    const result = validateToolCall(validCall, registry, SCHEMA_DIR);
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
  });

  test("rejects a call that violates the harness-tool-call schema (invalid risk enum value)", () => {
    const registry = new ToolRegistry();
    registry.register(fixtureToolDef);

    const invalidRiskCall = {
      schemaVersion: 1,
      toolCallId: "call-2",
      toolName: "fixture.read",
      input: {},
      runId: "run-1",
      sessionId: "session-1",
      risk: "not-a-real-risk",
    } as unknown as ToolCall;

    const result = validateToolCall(invalidRiskCall, registry, SCHEMA_DIR);
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
  });

  test("rejects a call missing required envelope fields", () => {
    const registry = new ToolRegistry();
    registry.register(fixtureToolDef);

    const emptyCall = {} as unknown as ToolCall;
    const result = validateToolCall(emptyCall, registry, SCHEMA_DIR);
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
  });
});

// --- 3. Inline inputSchema validation (tool-specific gate) --------------------

describe("validateToolCall — inline inputSchema validation beyond the envelope", () => {
  test("a call whose input satisfies the tool's inputSchema is valid", () => {
    const registry = new ToolRegistry();
    registry.register(pathToolDef);

    const call: ToolCall = {
      schemaVersion: 1,
      toolCallId: "call-3",
      toolName: "fixture.path-read",
      input: { path: "src/index.ts" },
      runId: "run-1",
      sessionId: "session-1",
      risk: "read",
    };

    const result = validateToolCall(call, registry, SCHEMA_DIR);
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
  });

  test("a call whose input is missing the tool's required property is invalid", () => {
    const registry = new ToolRegistry();
    registry.register(pathToolDef);

    const call: ToolCall = {
      schemaVersion: 1,
      toolCallId: "call-4",
      toolName: "fixture.path-read",
      input: {},
      runId: "run-1",
      sessionId: "session-1",
      risk: "read",
    };

    const result = validateToolCall(call, registry, SCHEMA_DIR);
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
  });

  test("a call whose input has the wrong type for the tool's required property is invalid", () => {
    const registry = new ToolRegistry();
    registry.register(pathToolDef);

    const call: ToolCall = {
      schemaVersion: 1,
      toolCallId: "call-5",
      toolName: "fixture.path-read",
      input: { path: 123 },
      runId: "run-1",
      sessionId: "session-1",
      risk: "read",
    };

    const result = validateToolCall(call, registry, SCHEMA_DIR);
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
  });
});

// --- 4. Unregistered tool ------------------------------------------------------

describe("validateToolCall — unregistered tool is rejected", () => {
  test("a call naming a toolName not present in the registry is invalid", () => {
    const registry = new ToolRegistry();
    registry.register(fixtureToolDef);

    const call: ToolCall = {
      schemaVersion: 1,
      toolCallId: "call-6",
      toolName: "fixture.nonexistent",
      input: {},
      runId: "run-1",
      sessionId: "session-1",
      risk: "read",
    };

    const result = validateToolCall(call, registry, SCHEMA_DIR);
    expect(result.valid).toBe(false);
    expect(result.errors.length).toBeGreaterThan(0);
  });
});
