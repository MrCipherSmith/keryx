// A Keryx Desktop question (`_keryx/ask_user`) goes through the recommendation journal, as a TUI question does: the
// record is opened with its arm before the card is raised, `_meta.keryx.preselected` follows that arm, and the answer
// is recorded on the "desktop" channel. The harness pins arm A for every project; these tests pin the arm they read.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pinDecisionArm, type Frame } from "./server-harness.test-helpers";
import { removeFixtureFiles, shellHarness, textRound, toolRound, updates } from "./shell-profile.test-helpers";

const TIMEOUT_MS = 60_000;
const ASK_CAPS = { _meta: { keryx: { askUser: true } } };
const ASK = {
  question: "Which colour?",
  options: [
    { id: "r", label: "Red", description: "warm" },
    { id: "b", label: "Blue", description: "cool", recommended: true },
  ],
  recommendationReason: "calm",
};

afterEach(() => {
  removeFixtureFiles();
});

type JournalLine = Record<string, unknown>;

function journalOf(root: string): JournalLine[] {
  const file = path.join(root, ".metaproject", "data", "decisions", "journal.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter((line) => line.trim().length > 0).map((line) => JSON.parse(line) as JournalLine);
}

interface Asked {
  readonly sessionId: string;
  readonly keryx: Record<string, unknown>;
  readonly labels: string[];
  readonly journal: JournalLine[];
  readonly notes: string[];
}

/** One `ask_user` over ACP in a project pinned to `arm`, answered on Desktop with `answer` (a label). */
async function askInArm(arm: "A" | "B" | "D", answer: string, ask: Record<string, unknown> = ASK): Promise<Asked> {
  const h = shellHarness({ clientCapabilities: ASK_CAPS, rounds: [toolRound("q1", "ask_user", ask), textRound("ok")] });
  try {
    pinDecisionArm(h.projectDir, arm);
    await h.initialize();
    const { sessionId } = await h.newSession();
    const promptId = h.prompt(sessionId, "ask me");
    const frame = (await h.waitFor((f) => f.method === "_keryx/ask_user")) as Frame & { params: { _meta?: { keryx?: Record<string, unknown> }; options: { label: string }[] } };
    h.respond(frame.id as string, { result: { outcome: "answered", answers: [answer] } });
    await h.waitFor((f) => f.id === promptId);
    const notes = updates(h.frames, "agent_message_chunk").map((u) => String(u.content?.text ?? ""));
    return { sessionId, keryx: frame.params._meta?.keryx ?? {}, labels: frame.params.options.map((o) => o.label), journal: journalOf(h.projectDir), notes };
  } finally {
    await h.end();
  }
}

describe("Desktop questions go through the recommendation journal", () => {
  test("arm A: the recommended option is named in _meta.keryx.preselected, and the question and its answer are recorded", async () => {
    const asked = await askInArm("A", "Blue");
    expect(asked.keryx["preselected"]).toBe("Blue");
    expect(asked.keryx["recommended"]).toBe("Blue");
    expect(asked.labels).toEqual(["Red", "Blue"]);
    const [open, answered] = asked.journal;
    expect(open).toMatchObject({ kind: "open", arm: "A", preselected: true, channel: "desktop", session: asked.sessionId, question: "Which colour?" });
    expect(answered).toMatchObject({ kind: "answer", id: open?.["id"], choice: "b" });
    expect(asked.journal).toHaveLength(2);
  }, TIMEOUT_MS);

  test("arm B: _meta.keryx.preselected is null, the mark stays, and a different pick is recorded and revealed in the chat", async () => {
    const asked = await askInArm("B", "Red");
    expect(asked.keryx).toHaveProperty("preselected", null);
    expect(asked.keryx["recommended"]).toBe("Blue");
    const [open, answered] = asked.journal;
    expect(open).toMatchObject({ kind: "open", arm: "B", preselected: false, channel: "desktop" });
    expect(answered).toMatchObject({ kind: "answer", id: open?.["id"], choice: "r" });
    expect(asked.notes.some((text) => text.includes('The agent recommended "Blue": calm'))).toBe(true);
  }, TIMEOUT_MS);

  test("arm D: no mark and nothing preselected; the reveal leaves out /decisions change, which Desktop does not offer", async () => {
    const asked = await askInArm("D", "Blue");
    expect(asked.keryx).toHaveProperty("preselected", null);
    expect(asked.keryx).not.toHaveProperty("recommended");
    expect([...asked.labels].sort()).toEqual(["Blue", "Red"]);
    expect(asked.journal[0]).toMatchObject({ kind: "open", arm: "D", showMark: false, channel: "desktop" });
    expect(asked.journal[1]).toMatchObject({ kind: "answer", choice: "b" });
    const reveal = asked.notes.find((text) => text.includes("Blind question."));
    expect(reveal).toBeDefined();
    expect(reveal).not.toContain("/decisions change");
  }, TIMEOUT_MS);

  test("an irreversible question is put in arm A whatever the pin, and Desktop is told it is irreversible", async () => {
    const asked = await askInArm("B", "Blue", { ...ASK, irreversible: true });
    expect(asked.keryx).toMatchObject({ preselected: "Blue", irreversible: true });
    expect(asked.journal[0]).toMatchObject({ kind: "open", arm: "A", forced: true, channel: "desktop" });
  }, TIMEOUT_MS);
});
