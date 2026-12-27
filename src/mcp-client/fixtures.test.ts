// Fixture-replay tests for `fixtures/mcp-client/codex/*` (flow 182, T13).
// Package: docs/requirements/keryx-mcp-client specification.md §5.3, §10.
//
// See `fixtures/mcp-client/codex/manifest.json`'s "provenance" note for full
// detail. Summary: T5's own live probe genuinely happened but its raw wire
// bytes were not preserved anywhere in this flow's bookkeeping, so T13 ran
// its OWN fresh live probe against a real `codex mcp-server` (codex-cli
// 0.147.0) using this package's own `connectCodexMcpClient` — the module
// under test — and reconstructed the literal wire JSON-RPC envelopes
// losslessly from the parsed values observed (`approve.jsonl`, `deny.jsonl`,
// `timeout.jsonl`: `captured: true`). `malformed-empty-content.SYNTHETIC.jsonl`
// and `missing-codex-call-id.SYNTHETIC.jsonl` remain hand-authored
// (`captured: false`) because those specific shapes could not be provoked
// against a compliant, real codex-cli 0.147.0 process — see their own
// caveats in the manifest. This file proves the PARSER (`wire.ts`) handles
// exactly these message shapes, live-captured ones included. AC3's "verified against the live process"
// clause is covered separately (and additionally) by the flag-gated
// `live-elicitation.smoke.test.ts`, not by this offline replay file.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "bun:test";
import { parseCodexEventNotification, parseElicitationCreateRequest } from "./wire";

const FIXTURES_DIR = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "fixtures",
  "mcp-client",
  "codex",
);

async function readJsonl(file: string): Promise<unknown[]> {
  const content = await readFile(path.join(FIXTURES_DIR, file), "utf8");
  return content
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as unknown);
}

describe("fixture manifest", () => {
  test("every fixture file listed in manifest.json exists and is valid JSONL", async () => {
    const manifestRaw = await readFile(path.join(FIXTURES_DIR, "manifest.json"), "utf8");
    const manifest = JSON.parse(manifestRaw) as {
      agent: { "codex-cli": { fixtures: Record<string, { captured: boolean }> } };
    };
    const names = Object.keys(manifest.agent["codex-cli"].fixtures);
    expect(names.length).toBeGreaterThan(0);
    for (const name of names) {
      const messages = await readJsonl(name);
      expect(messages.length).toBeGreaterThan(0);
      // Honesty check: a `.SYNTHETIC.` filename must be marked captured:false,
      // and a plain `.jsonl` filename (no `.SYNTHETIC.`) must be captured:true
      // — the filename and the manifest's own claim must never disagree.
      const captured = manifest.agent["codex-cli"].fixtures[name]?.captured;
      expect(captured).toBe(!name.includes(".SYNTHETIC."));
    }
  });
});

describe("approve.jsonl — live-captured (AC2, AC3 replay half)", () => {
  test("the event and the request parse with the same call id, and the event lists the decisions", async () => {
    const [notification, request] = await readJsonl("approve.jsonl");

    const CALL_ID = "call_tVcU5dnyLmvB3T757lTPjhMx"; // the real call_id captured live in this task's own T13 probe

    const event = parseCodexEventNotification(notification);
    expect(event).toBeDefined();
    expect(event?.callId).toBe(CALL_ID);
    expect(event?.availableDecisions).toEqual(["approved", "abort"]);

    const raw = parseElicitationCreateRequest(request);
    expect(raw).toBeDefined();
    expect(raw?.vendor.codex_call_id).toBe(CALL_ID);
    expect(raw?.requestedSchema).toEqual({ type: "object", properties: {} });
  });
});

describe("deny.jsonl — live-captured (AC2, AC3 replay half)", () => {
  test('the event and the request parse with the same call id, and "abort" is an offered decision', async () => {
    const [notification, request] = await readJsonl("deny.jsonl");

    const event = parseCodexEventNotification(notification);
    const raw = parseElicitationCreateRequest(request);
    expect(event?.callId).toBeString();
    expect(raw?.vendor.codex_call_id).toBe(event?.callId);
    expect(event?.availableDecisions).toContain("abort");
  });
});

describe("timeout.jsonl — live-captured (AC4)", () => {
  test("parses codex's own self-abort notification (turn_aborted, reason: interrupted) reproducing openai/codex#11816's condition", async () => {
    const messages = await readJsonl("timeout.jsonl");
    const abortNotification = messages[2];
    const event = parseCodexEventNotification(abortNotification);
    expect(event).toBeDefined();
    expect(event?.msgType).toBe("turn_aborted");
    expect((event?.raw as { reason?: unknown }).reason).toBe("interrupted");
  });
});

describe("malformed-empty-content.SYNTHETIC.jsonl (AC5)", () => {
  test("an elicitation with no sibling codex/event still parses", async () => {
    const [request] = await readJsonl("malformed-empty-content.SYNTHETIC.jsonl");
    const raw = parseElicitationCreateRequest(request);
    expect(raw).toBeDefined();
    // T5's finding: requestedSchema is always the trivial empty object — not
    // itself a malformed-content signal.
    expect(raw?.requestedSchema).toEqual({ type: "object", properties: {} });
  });
});

describe("missing-codex-call-id.SYNTHETIC.jsonl (PRD Requirement 5 version-skew)", () => {
  test("an elicitation with no codex_call_id at all still parses", async () => {
    const [request] = await readJsonl("missing-codex-call-id.SYNTHETIC.jsonl");
    const raw = parseElicitationCreateRequest(request);
    expect(raw).toBeDefined();
    expect(raw?.vendor.codex_call_id).toBeUndefined();
  });
});
