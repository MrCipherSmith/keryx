// The capability inventory (assistant v2 P4, AV-4.1, ADR-0004): every keryx verb and every request class is declared,
// and the floor is `never`.

import { describe, expect, test } from "bun:test";
import {
  CAPABILITIES,
  CHAT_TOOL_CAPABILITIES,
  REQUEST_CLASS_CAPABILITIES,
  capabilityApprovalEnabled,
  capabilityInventory,
  renderCapabilityInventory,
  requestCapability,
} from "./capabilities";
import { checkKeryxQuery, KERYX_QUERY_LEFT_OUT, KERYX_QUERY_USAGE, KERYX_QUERY_VERBS } from "./keryx-allowlist";
import { ASSISTANT_NEVER_ANSWERS } from "./request-answer";
import { SWITCH_ENV } from "./switches";
import { FLOOR_CLASSES, REQUEST_CLASSES, type AssistantRequest } from "./types";

function row(over: Partial<AssistantRequest> = {}): AssistantRequest {
  return {
    id: "req1",
    sessionId: "proj-s1",
    project: "/work/demo",
    class: "project-shell",
    kind: "execute",
    tool: "shell_exec",
    args: "bun test",
    reason: "run the tests",
    raisedAt: "2026-12-20T10:00:00.000Z",
    sessionStateRef: "proj-s1:turn-1",
    ...over,
  };
}

const words = (verb: { readonly words: readonly string[] }): string => verb.words.join(" ");

describe("keryx verbs", () => {
  test("every verb keryx_query runs is declared read, one row per spec", () => {
    expect(KERYX_QUERY_VERBS.length).toBe(KERYX_QUERY_USAGE.length);
    expect(KERYX_QUERY_VERBS.length).toBeGreaterThan(20);
    for (const verb of KERYX_QUERY_VERBS) expect(verb.capability).toBe("read");
  });

  test("a verb left out is refused by keryx_query and never also allowed", () => {
    const allowed = new Set(KERYX_QUERY_VERBS.map(words));
    for (const verb of KERYX_QUERY_LEFT_OUT) {
      expect(allowed.has(words(verb))).toBe(false);
      const verdict = checkKeryxQuery([...verb.words, ...(verb.words.length === 1 && verb.words[0] === "ctx" ? ["rg", "x"] : [])]);
      expect(verdict.ok).toBe(false);
      expect(verb.capability === "never" || verb.card !== undefined).toBe(true);
    }
    // No verb appears twice in the left-out list.
    expect(new Set(KERYX_QUERY_LEFT_OUT.map(words)).size).toBe(KERYX_QUERY_LEFT_OUT.length);
  });
});

describe("request classes", () => {
  test("every class has a capability", () => {
    for (const cls of REQUEST_CLASSES) expect(CAPABILITIES).toContain(REQUEST_CLASS_CAPABILITIES[cls].capability);
  });

  test("the floor and every class the assistant never answers are never", () => {
    for (const cls of FLOOR_CLASSES) expect(REQUEST_CLASS_CAPABILITIES[cls].capability).toBe("never");
    for (const cls of ASSISTANT_NEVER_ANSWERS) expect(REQUEST_CLASS_CAPABILITIES[cls].capability).toBe("never");
  });

  test("a shell command or an edit is change-with-card, a read and a bounded question are read", () => {
    expect(REQUEST_CLASS_CAPABILITIES["project-shell"].capability).toBe("change-with-card");
    expect(REQUEST_CLASS_CAPABILITIES["project-write"].capability).toBe("change-with-card");
    expect(REQUEST_CLASS_CAPABILITIES["read-only-tool"].capability).toBe("read");
    expect(REQUEST_CLASS_CAPABILITIES["question-clarify"].capability).toBe("read");
  });
});

describe("requestCapability", () => {
  test("a shell command is change-with-card whatever its text, and never a read", () => {
    expect(requestCapability(row())).toBe("change-with-card");
    expect(requestCapability(row({ args: "git status" }))).toBe("change-with-card");
    // A shell_exec that arrived labelled as a read is still not a read.
    expect(requestCapability(row({ class: "read-only-tool" }))).toBe("change-with-card");
  });

  test("the effective class decides: a publish or destructive command is never, whatever the stored class", () => {
    expect(requestCapability(row({ args: "git push origin main" }))).toBe("never");
    expect(requestCapability(row({ args: "rm -rf /" }))).toBe("never");
    // A delete the destructive check does not catch is still never answered as a read: it goes to the card.
    expect(requestCapability(row({ args: "rm -rf build" }))).toBe("change-with-card");
    expect(requestCapability(row({ asker: "assistant-chat" }))).toBe("never");
  });

  test("a read is read; an unknown call is never; an unknown question is a read", () => {
    expect(requestCapability(row({ class: "read-only-tool", kind: "read", tool: "read_file", args: "a.ts" }))).toBe("read");
    expect(requestCapability(row({ class: "unknown", kind: "edit", tool: "apply_patch" }))).toBe("never");
    expect(requestCapability(row({ class: "unknown", kind: "ask", tool: "_keryx/ask_user", args: { question: "Why?", options: [], allowFreeform: true } }))).toBe("read");
  });
});

describe("the flag", () => {
  test("approval by capability is off by default; the variable turns it on with 1", () => {
    expect(capabilityApprovalEnabled({})).toBe(false);
    expect(capabilityApprovalEnabled({ [SWITCH_ENV.capabilities]: "0" })).toBe(false);
    expect(capabilityApprovalEnabled({ [SWITCH_ENV.capabilities]: "true" })).toBe(false);
    expect(capabilityApprovalEnabled({ [SWITCH_ENV.capabilities]: "1" })).toBe(true);
  });
});

describe("the inventory", () => {
  test("lists chat tools, the cards passed in, every keryx verb and every request class", () => {
    const rows = capabilityInventory(["review_publish", "project_flow_start", "review_publish", "schedule_create"]);
    const of = (kind: string) => rows.filter((r) => r.kind === kind).map((r) => r.name);
    expect(of("chat-tool")).toEqual(Object.keys(CHAT_TOOL_CAPABILITIES));
    // Cards are deduplicated, sorted, and a chat tool that is also a card keeps its own row.
    expect(of("operator-card")).toEqual(["project_flow_start", "review_publish"]);
    expect(rows.filter((r) => r.kind === "operator-card").every((r) => r.capability === "change-with-card")).toBe(true);
    expect(of("keryx-verb").length).toBe(KERYX_QUERY_VERBS.length + KERYX_QUERY_LEFT_OUT.length);
    expect(of("request-class")).toEqual([...REQUEST_CLASSES]);
  });

  test("the text names each capability and says whether the flag is on", () => {
    const rows = capabilityInventory(["review_publish"]);
    const off = renderCapabilityInventory(rows, false);
    for (const capability of CAPABILITIES) expect(off).toContain(capability);
    expect(off).toContain("keryx wiki ask");
    expect(off).toContain("review_publish");
    expect(off).toContain("switches.capabilities is off");
    expect(renderCapabilityInventory(rows, true)).toContain("switches.capabilities is on");
  });
});
