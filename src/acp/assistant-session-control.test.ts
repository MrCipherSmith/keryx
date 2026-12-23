// project_session_ask and project_session_stop (assistant v2, owner decisions 2026-12-22).
//
// AC1  ask answers through the project session's Side path with that session's status; the answer is untrusted; it
//      never asks for approval, never starts a turn and never queues a text
// AC2  stop always takes the operator's card, in every mode, and acts only on exactly what the card showed; its result
//      says what was stopped and the queue state; with thenSend it goes as a send (Send now), so its reply follows
//
// The unit tests call the tools with injected client seams; the wire tests drive `runAcpServer` in-process.

import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { SessionFeedDeps } from "../assistant/session-feed";
import { registerProject } from "../lib/project-registry";
import type { AssistantProject } from "./assistant-project-refresh";
import { ASSISTANT_PROJECT_REPLIES_CAPABILITY } from "./assistant-project-replies";
import {
  ASSISTANT_SESSION_CONTROL_CAPABILITY,
  clientControlsSessions,
  projectSessionAskTool,
  projectSessionStopTool,
  sessionStatus,
  type AskProjectRequest,
  type StopProjectRequest,
} from "./assistant-session-control";
import { ASSISTANT_SEND_TO_PROJECT_CAPABILITY, BUSY_HINT, assistantTools, type AcpAssistantToolsInput } from "./assistant-tools";
import type { AcpClientRequestOutcome } from "./client-requests";
import { ACP_PERMISSION_OPTION_IDS } from "./permission";
import { KERYX_ACP_EXTENSION_METHODS } from "./profile";
import { ACP_CLIENT_METHODS } from "./protocol";
import type { Frame } from "./server-harness.test-helpers";
import { callsOf, removeFixtureFiles, shellHarness, textRound, toolRound, type Round, type ShellHarness } from "./shell-profile.test-helpers";

const TIMEOUT_MS = 60_000;
const SEND = KERYX_ACP_EXTENSION_METHODS.assistantSendToProject;

const cleanup: string[] = [];
afterEach(() => {
  removeFixtureFiles();
  for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
  cleanup.push(dir);
  return dir;
}

const ALPHA: AssistantProject = { projectId: "id-alpha", path: "/work/alpha", displayName: "alpha", registered: true, desktop: false };
const result = (value: unknown): AcpClientRequestOutcome => ({ kind: "result", result: value });

function deps(extra: Partial<AcpAssistantToolsInput> = {}): AcpAssistantToolsInput {
  return { listProjects: () => [ALPHA], listSessions: async () => ({ sessions: [], sources: [], sourcesCovered: [] }) as never, sendToProject: async () => result({}), ...extra };
}

describe("AC1 — project_session_ask", () => {
  test("answers with the Side answer, marked untrusted, and the session's status; no approval is asked", async () => {
    const asked: AskProjectRequest[] = [];
    const tool = projectSessionAskTool(
      deps({
        askProject: async (request) => {
          asked.push(request);
          return result({
            opened: true,
            sessionId: "alpha-s1",
            ask: { answer: "It is running the unit tests.", status: { busy: true, turnRunningMs: 95_400, lastTool: "shell_exec", queueLength: 2, queuePaused: true, waitingOnCard: false } },
          });
        },
        projectRequests: { route: () => ({ ok: false, reason: "x" }), answer: () => ({ ok: false, reason: "x" }) as never, pendingForProject: () => [{ requestId: "r1", sessionId: "alpha-s1", kind: "permission", summary: "s" }] },
      }),
    );
    expect(tool.definition.risk).toBe("read");
    expect(tool.confirmation).toBeUndefined();
    const out = await tool.invoke({ project: "alpha", question: "  What are you doing?  " });
    expect(out.isError).toBe(false);
    expect(out.untrusted).toBe(true);
    expect(asked).toEqual([{ project: "/work/alpha", question: "What are you doing?" }]);
    expect(JSON.parse(out.output)).toEqual({
      answered: true,
      project: "/work/alpha",
      sessionId: "alpha-s1",
      answer: "It is running the unit tests.",
      status: {
        busy: true,
        turnRunningSeconds: 95,
        lastTool: "shell_exec",
        queueLength: 2,
        queuePaused: true,
        waitingOnCard: false,
        pendingRequests: [{ requestId: "r1", sessionId: "alpha-s1", kind: "permission" }],
      },
    });
  });

  test("an idle session's status has no turn age; a session that gave no answer still reports its status", async () => {
    const tool = projectSessionAskTool(deps({ askProject: async () => result({ opened: true, sessionId: "alpha-s1", ask: { error: "Side model failed", status: { busy: false, turnRunningMs: 4_000, queueLength: 0 } } }) }));
    const out = await tool.invoke({ project: "alpha", question: "Done?" });
    expect(out.isError).toBe(false);
    // Review r1 m3: the reason and the last tool are the session's own text.
    expect(out.untrusted).toBe(true);
    expect(JSON.parse(out.output)).toEqual({ answered: false, project: "/work/alpha", sessionId: "alpha-s1", reason: "Side model failed", status: { busy: false, queueLength: 0, waitingOnCard: false } });
  });

  test("refusals name the cause and ask nothing: no capability, an old Desktop, an empty or long question, a closed project", async () => {
    const never = async (): Promise<AcpClientRequestOutcome> => {
      throw new Error("nothing should be asked");
    };
    const { sendToProject: _sendToProject, ...withoutClient } = deps();
    const noClient = await projectSessionAskTool(withoutClient).invoke({ project: "alpha", question: "Hi?" });
    expect(noClient.output).toContain(ASSISTANT_SESSION_CONTROL_CAPABILITY);
    const oldDesktop = await projectSessionAskTool(deps()).invoke({ project: "alpha", question: "Hi?" });
    expect(oldDesktop.output).toContain("too old");
    const tool = projectSessionAskTool(deps({ askProject: never }));
    expect((await tool.invoke({ project: "alpha", question: " " })).output).toContain("`question` is empty");
    expect((await tool.invoke({ project: "alpha", question: "x".repeat(4_001) })).output).toContain("longer than");
    expect((await tool.invoke({ project: "nope", question: "Hi?" })).output).toContain("is not a project");
    const closed = await projectSessionAskTool(deps({ askProject: async () => result({ opened: false, reason: "not-open: alpha is not open in Keryx Desktop; nothing was asked" }) })).invoke({ project: "alpha", question: "Hi?" });
    expect(closed.isError).toBe(true);
    expect(closed.output).toContain("not-open");
  });

  test("the status is bounded and cleaned: no negative counts, no control characters, a paused mark only with a queue", () => {
    expect(sessionStatus({ busy: true, turnRunningMs: -5, lastTool: "a\u0007b", queueLength: 0, queuePaused: true, waitingOnCard: true }, [])).toEqual({ busy: true, lastTool: "ab", queueLength: 0, waitingOnCard: true });
  });
});

describe("AC2 — project_session_stop", () => {
  function stopTool(answer: (request: StopProjectRequest) => unknown = () => ({ opened: true, sessionId: "alpha-s1", stop: { stopped: true, queueLength: 1, queuePaused: true } })) {
    const stops: StopProjectRequest[] = [];
    const tool = projectSessionStopTool(deps({ stopProject: async (request) => (stops.push(request), result(answer(request))), drivenSessionsOf: () => ["alpha-s1"] }));
    return { tool, stops };
  }

  test("every call takes the card, whatever the mode; only the confirmed project, session and text are acted on, once", async () => {
    const { tool, stops } = stopTool();
    expect(tool.definition.risk).toBe("write");
    expect(tool.confirmationApplies).toBeUndefined();
    const input = { project: "alpha", sessionId: "alpha-s1" };
    const card = await tool.confirmation?.(input);
    if (card === undefined || !("token" in card) || card.token === undefined) throw new Error("expected a card with a token");
    expect(card.title).toBe("Stop the running turn in alpha?");
    expect(card.card.join("\n")).toContain("Session: alpha-s1");
    expect(card.card.join("\n")).toContain("queue is paused");
    // No card, a forged token, a policy's answer, another session: nothing is stopped.
    expect((await tool.invoke(input)).output).toContain("was not confirmed");
    expect((await tool.invoke(input, { confirmationToken: "forged", confirmationVia: "local" })).isError).toBe(true);
    expect((await tool.invoke(input, { confirmationToken: card.token, confirmationVia: "auto" })).isError).toBe(true);
    const again = await tool.confirmation?.(input);
    if (again === undefined || !("token" in again) || again.token === undefined) throw new Error("expected a card with a token");
    expect((await tool.invoke({ project: "alpha", sessionId: "alpha-s2" }, { confirmationToken: again.token, confirmationVia: "local" })).isError).toBe(true);
    expect(stops).toEqual([]);
    const confirmed = await tool.confirmation?.(input);
    if (confirmed === undefined || !("token" in confirmed) || confirmed.token === undefined) throw new Error("expected a card with a token");
    const out = await tool.invoke(input, { confirmationToken: confirmed.token, confirmationVia: "remote" });
    expect(out.isError).toBe(false);
    expect(stops).toEqual([{ project: "/work/alpha", projectSessionId: "alpha-s1", workOrigin: "unknown" }]);
    expect(JSON.parse(out.output)).toMatchObject({ stopped: true, sessionId: "alpha-s1", queueLength: 1, queuePaused: true });
    expect(JSON.parse(out.output).note).toContain("paused");
    expect((await tool.invoke(input, { confirmationToken: confirmed.token, confirmationVia: "local" })).isError).toBe(true);
    expect(stops).toHaveLength(1);
  });

  test("thenSend is Send now: the card shows the text, and the result says it went first", async () => {
    const { tool, stops } = stopTool(() => ({ opened: true, sessionId: "alpha-s1", queued: true, stop: { stopped: true, queueLength: 1 } }));
    const input = { project: "alpha", thenSend: "Stop that and run only the lint." };
    const card = await tool.confirmation?.(input);
    if (card === undefined || !("token" in card) || card.token === undefined) throw new Error("expected a card with a token");
    expect(card.title).toBe("Stop the running turn in alpha and send this now?");
    expect(card.card.join("\n")).toContain("Then send: Stop that and run only the lint.");
    const out = await tool.invoke(input, { confirmationToken: card.token, confirmationVia: "local" });
    expect(stops).toEqual([{ project: "/work/alpha", projectSessionId: "alpha-s1", workOrigin: "unknown", thenSend: "Stop that and run only the lint." }]);
    expect(JSON.parse(out.output)).toMatchObject({ stopped: true, thenSend: "first-in-queue", queueLength: 1 });
    expect(JSON.parse(out.output).queuePaused).toBeUndefined();
  });

  test("an idle session: nothing was stopped, and a thenSend text was sent as usual", async () => {
    const { tool } = stopTool(() => ({ opened: true, sessionId: "alpha-s1", stop: { stopped: false, queueLength: 0 } }));
    const input = { project: "alpha", thenSend: "run the tests" };
    const card = await tool.confirmation?.(input);
    if (card === undefined || !("token" in card) || card.token === undefined) throw new Error("expected a card with a token");
    const out = JSON.parse((await tool.invoke(input, { confirmationToken: card.token, confirmationVia: "local" })).output);
    expect(out).toMatchObject({ stopped: false, thenSend: "sent" });
    expect(out.note).toContain("no turn was running");
  });

  // Review r1 M2: the card always names the session, the token binds it, and it is always sent: never "whichever
  // session the view shows when the stop runs".
  test("without sessionId the only session this chat drove is resolved before the card, shown, bound and sent", async () => {
    const { tool, stops } = stopTool();
    const card = await tool.confirmation?.({ project: "alpha" });
    if (card === undefined || !("token" in card) || card.token === undefined) throw new Error("expected a card with a token");
    expect(card.card).toContain("Session: alpha-s1");
    // The same card does not stop another session named later.
    expect((await tool.invoke({ project: "alpha", sessionId: "alpha-s2" }, { confirmationToken: card.token, confirmationVia: "local" })).isError).toBe(true);
    const again = await tool.confirmation?.({ project: "alpha" });
    if (again === undefined || !("token" in again) || again.token === undefined) throw new Error("expected a card with a token");
    await tool.invoke({ project: "alpha" }, { confirmationToken: again.token, confirmationVia: "local" });
    expect(stops).toEqual([{ project: "/work/alpha", projectSessionId: "alpha-s1", workOrigin: "unknown" }]);
  });

  test("without sessionId, none or several driven sessions are refused before the card", async () => {
    for (const driven of [[], ["alpha-s1", "alpha-s2"]]) {
      const tool = projectSessionStopTool(deps({ stopProject: async () => result({}), drivenSessionsOf: () => driven }));
      expect(tool.refuseBeforeApproval?.({ project: "alpha" })?.output).toContain("pass `sessionId`");
      expect(await tool.confirmation?.({ project: "alpha" })).toMatchObject({ error: expect.stringContaining("sessionId") });
      expect(tool.refuseBeforeApproval?.({ project: "alpha", sessionId: "alpha-s9" })).toBeUndefined();
    }
  });

  test("a bad input or a project nobody knows is refused before the card", () => {
    const { tool } = stopTool();
    expect(tool.refuseBeforeApproval?.({ project: "alpha" })).toBeUndefined();
    expect(tool.refuseBeforeApproval?.({ project: "nope" })?.output).toContain("is not a project");
    expect(tool.refuseBeforeApproval?.({ project: "alpha", thenSend: " " })?.output).toContain("thenSend");
    expect(tool.refuseBeforeApproval?.({ project: "alpha", sessionId: "a\u0000b" })?.output).toContain("sessionId");
    expect(projectSessionStopTool(deps()).refuseBeforeApproval?.({ project: "alpha" })?.output).toContain("too old");
  });
});

describe("project_session_send points the model at ask and stop", () => {
  test("its description names both, and a queued result carries the hint", async () => {
    const send = assistantTools(deps({ sendToProject: async () => result({ opened: true, sessionId: "alpha-s1", queued: true }) })).find((t) => t.definition.name === "project_session_send");
    if (send === undefined) throw new Error("no send tool");
    expect(send.definition.description).toContain("project_session_ask");
    expect(send.definition.description).toContain("project_session_stop");
    const out = JSON.parse((await send.invoke({ project: "alpha", text: "status?" })).output);
    expect(out.busyHint).toBe(BUSY_HINT);
  });

  test("the capability is read from initialize _meta.keryx", () => {
    expect(clientControlsSessions({ _meta: { keryx: { [ASSISTANT_SESSION_CONTROL_CAPABILITY]: true } } })).toBe(true);
    expect(clientControlsSessions({ _meta: { keryx: {} } })).toBe(false);
    expect(clientControlsSessions(undefined)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// The server wiring
// ---------------------------------------------------------------------------

function wire(rounds: readonly Round[], control = true): { h: ShellHarness; alpha: string } {
  const base = tempDir("keryx-session-control-");
  const configDir = path.join(base, "config");
  mkdirSync(configDir);
  const alpha = path.join(base, "alpha");
  mkdirSync(path.join(alpha, ".metaproject"), { recursive: true });
  expect(registerProject(alpha, { dir: configDir, displayName: "alpha" }).ok).toBe(true);
  const NO_FEED: SessionFeedDeps = { remote: () => [], leases: () => [], presence: () => [] };
  const h = shellHarness({
    rounds,
    clientCapabilities: {
      _meta: { keryx: { [ASSISTANT_SEND_TO_PROJECT_CAPABILITY]: true, [ASSISTANT_PROJECT_REPLIES_CAPABILITY]: true, ...(control ? { [ASSISTANT_SESSION_CONTROL_CAPABILITY]: true } : {}) } },
    },
    serverOptions: {
      profile: "assistant",
      assistantWorkspace: path.join(base, "assistant"),
      shellConfigDir: configDir,
      assistantSessionFeed: NO_FEED,
    },
  });
  return { h, alpha };
}

/** Runs one prompt to its reply, answering each permission ask with `decide` and each send with `answer`. */
async function drive(h: ShellHarness, sessionId: string, text: string, decide: string, answer: (frame: Frame) => unknown): Promise<{ asks: Frame[]; sends: Frame[] }> {
  const start = h.frames.length;
  const promptId = h.prompt(sessionId, text);
  const answered = new Set<unknown>();
  const asks: Frame[] = [];
  const sends: Frame[] = [];
  for (;;) {
    const next = await h.waitFor(
      (f) => (f.id === promptId && f.method === undefined) || ((f.method === ACP_CLIENT_METHODS.sessionRequestPermission || f.method === SEND) && !answered.has(f.id) && h.frames.indexOf(f) >= start),
    );
    if (next.method === undefined) return { asks, sends };
    answered.add(next.id);
    if (next.method === SEND) {
      sends.push(next);
      h.respond(next.id, { result: answer(next) });
    } else {
      asks.push(next);
      h.respond(next.id, { result: { outcome: { outcome: "selected", optionId: decide } } });
    }
  }
}

const outputOf = (h: ShellHarness, name: string): string => callsOf(h.frames, name).updates.map((u) => String(u.rawOutput ?? "")).join("\n");

describe("wire: the assistant reaches Desktop through send_to_project marked ask or stop", () => {
  test("ask goes out unasked, marked ask, with no text; the answer comes back untrusted", async () => {
    const { h, alpha } = wire([toolRound("c1", "project_session_ask", { project: "alpha", question: "What are you doing?" }), textRound("It runs tests.")]);
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      const { asks, sends } = await drive(h, sessionId, "what is alpha doing?", ACP_PERMISSION_OPTION_IDS.rejectOnce, () => ({
        opened: true,
        sessionId: "alpha-s1",
        ask: { answer: "Running the unit tests.", status: { busy: true, queueLength: 0 } },
      }));
      expect(asks).toEqual([]);
      expect(sends).toHaveLength(1);
      expect(sends[0]?.params).toMatchObject({ sessionId, project: alpha, text: "", newSession: false, ask: true, question: "What are you doing?" });
      expect(outputOf(h, "project_session_ask")).toContain("Running the unit tests.");
    } finally {
      await h.end();
    }
  }, TIMEOUT_MS);

  test("stop takes the operator's card even in trust mode; a declined card stops nothing", async () => {
    const { h, alpha } = wire([
      toolRound("c1", "project_session_stop", { project: "alpha", sessionId: "alpha-s1" }),
      textRound("Not stopped."),
      toolRound("c2", "project_session_stop", { project: "alpha", sessionId: "alpha-s1" }),
      textRound("Stopped."),
    ]);
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      const mode = h.request("session/set_mode", { sessionId, modeId: "trust" });
      await h.waitFor((f) => f.id === mode);
      const declined = await drive(h, sessionId, "stop alpha", ACP_PERMISSION_OPTION_IDS.rejectOnce, () => {
        throw new Error("nothing should reach Desktop");
      });
      expect(declined.asks).toHaveLength(1);
      expect(declined.sends).toEqual([]);
      const allowed = await drive(h, sessionId, "stop alpha", ACP_PERMISSION_OPTION_IDS.allowOnce, () => ({ opened: true, sessionId: "alpha-s1", stop: { stopped: true, queueLength: 0 } }));
      expect(allowed.asks).toHaveLength(1);
      expect(JSON.stringify(allowed.asks[0]?.params)).toContain("Stop the running turn in alpha?");
      expect(allowed.sends[0]?.params).toMatchObject({ sessionId, project: alpha, text: "", stop: true, projectSessionId: "alpha-s1" });
      expect(outputOf(h, "project_session_stop")).toContain('"stopped":true');
    } finally {
      await h.end();
    }
  }, TIMEOUT_MS);

  test("stop with thenSend goes as a send carrying the text, marked stop", async () => {
    const { h, alpha } = wire([toolRound("c1", "project_session_stop", { project: "alpha", sessionId: "alpha-s1", thenSend: "run only lint" }), textRound("Done.")]);
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      const { sends } = await drive(h, sessionId, "stop alpha and lint", ACP_PERMISSION_OPTION_IDS.allowOnce, () => ({ opened: true, sessionId: "alpha-s1", queued: true, stop: { stopped: true, queueLength: 1 } }));
      expect(sends[0]?.params).toMatchObject({ sessionId, project: alpha, text: "run only lint", newSession: false, stop: true, projectSessionId: "alpha-s1" });
      expect(outputOf(h, "project_session_stop")).toContain('"thenSend":"first-in-queue"');
    } finally {
      await h.end();
    }
  }, TIMEOUT_MS);

  // Review r1 m1: a stop whose text the session did not take is not a send that went out: the chat neither waits on a
  // reply for it nor counts the session as one it drives (so a stop naming no session still has none to pick).
  test("a stop whose text was not sent leaves no driven session behind", async () => {
    const { h } = wire([
      toolRound("c1", "project_session_stop", { project: "alpha", sessionId: "alpha-s1", thenSend: "run only lint" }),
      textRound("Stopped, text not sent."),
      toolRound("c2", "project_session_stop", { project: "alpha" }),
      textRound("Which session?"),
    ]);
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      await drive(h, sessionId, "stop alpha and lint", ACP_PERMISSION_OPTION_IDS.allowOnce, () => ({ opened: true, sessionId: "alpha-s1", sent: false, sendReason: "queue full", stop: { stopped: true, queueLength: 0 } }));
      expect(outputOf(h, "project_session_stop")).toContain('"thenSend":"not-sent"');
      const second = await drive(h, sessionId, "stop alpha again", ACP_PERMISSION_OPTION_IDS.allowOnce, () => {
        throw new Error("nothing should reach Desktop");
      });
      expect(second.asks).toEqual([]);
      expect(outputOf(h, "project_session_stop")).toContain("this chat sent no work to a session");
    } finally {
      await h.end();
    }
  }, TIMEOUT_MS);

  test("a Desktop without session control: both tools refuse and nothing goes out", async () => {
    const { h } = wire([toolRound("c1", "project_session_ask", { project: "alpha", question: "Hi?" }), textRound("Cannot.")], false);
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      const { sends } = await drive(h, sessionId, "ask alpha", ACP_PERMISSION_OPTION_IDS.rejectOnce, () => {
        throw new Error("nothing should reach Desktop");
      });
      expect(sends).toEqual([]);
      expect(outputOf(h, "project_session_ask")).toContain("too old");
    } finally {
      await h.end();
    }
  }, TIMEOUT_MS);
});
