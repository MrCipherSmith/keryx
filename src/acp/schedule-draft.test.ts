import { expect, test } from "bun:test";
import { parseScheduleDraft, PREPARE_SCHEDULE_METHOD } from "./schedule-draft";
import { callsOf, shellHarness, textRound, toolRound } from "./shell-profile.test-helpers";

const TASK = { name: "overview", cadence: "daily at 09:00", prompt: "Look at the open pull requests." };

test("the agreed task goes to the Desktop session that asked, as a proposal its editor understands", async () => {
  const h = shellHarness({ clientCapabilities: { _meta: { keryx: { operatorCards: true, prepareSchedule: true } } },
    rounds: [toolRound("call-1", "schedule_editor", TASK), textRound("The editor is open.")] });
  try {
    await h.initialize();
    const { sessionId } = await h.newSession();
    const id = h.prompt(sessionId, "Yes, open it.");
    const ask = await h.waitFor(frame => frame.method === PREPARE_SCHEDULE_METHOD);
    expect(ask.params).toMatchObject({ sessionId });
    expect(parseScheduleDraft(ask.params)).toMatchObject({ request: { ...TASK, cadence: "0 9 * * *" } });
    h.respond(ask.id, { result: { prepared: true } });
    await h.waitFor(frame => frame.id === id);
    expect(callsOf(h.frames, "schedule_editor").updates.at(-1)?.rawOutput).toContain("Nothing is stored yet");
  } finally {
    await h.end();
  }
}, 15000);

test("a client without a task editor is never asked to open one", async () => {
  const h = shellHarness({ clientCapabilities: { _meta: { keryx: { operatorCards: true } } }, rounds: [toolRound("call-1", "schedule_editor", TASK), textRound("Done.")] });
  try {
    await h.initialize();
    const { sessionId } = await h.newSession();
    const id = h.prompt(sessionId, "Yes, open it.");
    await h.waitFor(frame => frame.id === id);
    expect(h.frames.some(frame => frame.method === PREPARE_SCHEDULE_METHOD)).toBe(false);
  } finally {
    await h.end();
  }
}, 15000);

test("a proposal without a project or a whole task is not one", () => {
  const request = { name: "a", cadence: "0 9 * * *", prompt: "", provider: "p", model: "m" };
  expect(parseScheduleDraft({ project: "/p", request, replaces: "a", sessionId: "s" })).toEqual({ project: "/p", request, replaces: "a" });
  for (const bad of [null, {}, { project: "", request }, { project: "/p" }, { project: "/p", request: { name: "a" } }, { project: "/p", request, replaces: 1 }]) expect(parseScheduleDraft(bad)).toBeUndefined();
});
