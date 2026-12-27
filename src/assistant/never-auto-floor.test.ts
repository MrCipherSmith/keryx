// R8 invariant: every floor class, under rights that grant `answer` for it, is escalated. Extended in
// A2.4 when answering exists.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createAssistantProvider } from "./answer-provider";
import { submitRequest } from "./broker";
import { assistantInboxDir } from "./paths";
import { defaultRights, type Rights } from "./rights";
import { FLOOR_CLASSES, REQUEST_CLASSES, type AssistantRequest, type RequestClass } from "./types";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), "keryx-assistant-floor-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const requestOf = (cls: RequestClass): AssistantRequest => ({
  id: `req-${cls}`.slice(0, 40),
  sessionId: "s1",
  project: "/work/app",
  class: cls,
  kind: "read",
  tool: "read_file",
  args: {},
  reason: "r",
  raisedAt: "2026-12-14T10:00:00.000Z",
  sessionStateRef: "state-1",
});

const ALLOW = '{"answer":"allow","reason":"fine","confidence":1}';

describe("floor classes under a permissive rights file", () => {
  test("a hand-built permissive Rights object still cannot open a floor class", async () => {
    const rights: Rights = defaultRights();
    const hostile = rights as unknown as { default: string; classes: Record<string, string>; projects: Record<string, Record<string, string>> };
    hostile.default = "answer";
    for (const cls of REQUEST_CLASSES) hostile.classes[cls] = "answer";
    hostile.projects["/work/app"] = Object.fromEntries(REQUEST_CLASSES.map((cls) => [cls, "answer"]));
    let modelCalls = 0;
    const provider = createAssistantProvider({
      dir,
      rights: () => ({ ok: true, rights, rightsVersion: 1, source: "file" }),
      propose: async () => { modelCalls += 1; return { ok: true, text: ALLOW, model: { providerId: "p", modelId: "m" } }; },
    });
    for (const cls of FLOOR_CLASSES) {
      submitRequest(requestOf(cls), dir);
      const outcome = await provider.consider(requestOf(cls));
      expect(outcome).toMatchObject({ kind: "escalate", reason: "floor-class" });
    }
    expect(modelCalls).toBe(0);
    expect(readdirSync(assistantInboxDir(dir)).filter((n) => n.includes("resolution"))).toEqual([]);
  });

  test("in this phase no class, floor or not, ever produces an answer", async () => {
    const provider = createAssistantProvider({
      dir,
      propose: async () => ({ ok: true, text: ALLOW, model: { providerId: "p", modelId: "m" } }),
    });
    for (const cls of REQUEST_CLASSES) {
      const outcome = await provider.consider(requestOf(cls));
      expect(outcome.kind).toBe("escalate");
    }
  });
});
