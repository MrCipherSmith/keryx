// Flow 567 (T7, AC5): a Desktop permission request is not waited on without bound. Past its wall-clock cap the
// request is withdrawn, the call is denied and does not run, and an answer that arrives afterwards changes nothing.

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import path from "node:path";
import { ACP_PERMISSION_OPTION_IDS } from "./permission";
import { ACP_CANCEL_REQUEST_METHOD, ACP_CLIENT_METHODS } from "./protocol";
import {
  ACP_PERMISSION_TIMEOUT_MAX_MS,
  ACP_PERMISSION_TIMEOUT_MIN_MS,
  DEFAULT_ACP_PERMISSION_TIMEOUT_MS,
  ENV_ACP_PERMISSION_TIMEOUT_MS,
  resolveAcpPermissionTimeoutMs,
} from "./permission-timeout";
import { callsOf, removeFixtureFiles, shellHarness, textRound, toolRound, updates } from "./shell-profile.test-helpers";

const TIMEOUT_MS = 20_000;

afterEach(() => {
  removeFixtureFiles();
});

describe("resolveAcpPermissionTimeoutMs", () => {
  const of = (value: string) => resolveAcpPermissionTimeoutMs(undefined, { [ENV_ACP_PERMISSION_TIMEOUT_MS]: value });

  test("defaults to 30 minutes with nothing set, a blank, a non-number or a non-positive value", () => {
    expect(DEFAULT_ACP_PERMISSION_TIMEOUT_MS).toBe(30 * 60_000);
    expect(resolveAcpPermissionTimeoutMs(undefined, {})).toBe(DEFAULT_ACP_PERMISSION_TIMEOUT_MS);
    for (const value of ["", "  ", "soon", "0", "-5"]) expect(of(value)).toBe(DEFAULT_ACP_PERMISSION_TIMEOUT_MS);
  });

  test("reads the env value in ms or with a unit, at most 24 h", () => {
    expect(of("120000")).toBe(120_000);
    expect(of("30m")).toBe(30 * 60_000);
    expect(of("2s")).toBe(2_000);
    expect(of(String(ACP_PERMISSION_TIMEOUT_MIN_MS))).toBe(ACP_PERMISSION_TIMEOUT_MIN_MS);
    expect(of("48h")).toBe(ACP_PERMISSION_TIMEOUT_MAX_MS);
    expect(of(String(10 * 24 * 60 * 60_000))).toBe(ACP_PERMISSION_TIMEOUT_MAX_MS);
  });

  test("a value that is no time, or too short to answer in, is not used, and a warning says so", () => {
    for (const value of ["soon", "30x", "90", "0", "-5"]) {
      const warnings: string[] = [];
      expect(resolveAcpPermissionTimeoutMs(undefined, { [ENV_ACP_PERMISSION_TIMEOUT_MS]: value }, (message) => warnings.push(message))).toBe(DEFAULT_ACP_PERMISSION_TIMEOUT_MS);
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain(`${ENV_ACP_PERMISSION_TIMEOUT_MS}="${value}" is not used`);
    }
  });

  test("the server option wins and is used as given", () => {
    expect(resolveAcpPermissionTimeoutMs(150, { [ENV_ACP_PERMISSION_TIMEOUT_MS]: "120000" })).toBe(150);
  });
});

describe("AC5: an unanswered Desktop permission request is denied at its cap", () => {
  test("the call is denied and not run, the card is withdrawn, the operator is told, and a late allow is ignored", async () => {
    const h = shellHarness({
      rounds: [toolRound("x1", "shell_exec", { command: "touch must-not-run" }), textRound("done")],
      serverOptions: { permissionTimeoutMs: 150 },
    });
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      const marker = path.join(h.projectDir, "must-not-run");
      const promptId = h.prompt(sessionId, "go");
      const ask = await h.waitFor((f) => f.method === ACP_CLIENT_METHODS.sessionRequestPermission);

      // Nobody answers: the turn still ends, on its own.
      const reply = await h.waitFor((f) => f.id === promptId && f.method === undefined);
      expect(reply.error).toBeUndefined();
      expect(reply.result?.["stopReason"]).toBe("end_turn");

      // The request was withdrawn by ACP's own cancel, naming this request.
      const cancel = h.frames.find((f) => f.method === ACP_CANCEL_REQUEST_METHOD);
      expect(cancel).toBeDefined();
      expect(JSON.stringify(cancel?.params)).toContain(String(ask.id));

      // The call was denied and ran nothing, and the model is told nobody answered, not that the operator said no.
      const shell = callsOf(h.frames, "shell_exec");
      expect(shell.announced).toHaveLength(1);
      expect(JSON.stringify(shell.updates)).toContain("nobody answered its approval within 1 s");
      expect(JSON.stringify(shell.updates)).not.toContain("not approved by the user");
      expect(existsSync(marker)).toBe(false);

      // The operator is told the approval timed out.
      const notes = updates(h.frames, "agent_message_chunk").map((u) => u.content?.text ?? "").join("");
      expect(notes).toContain("the approval timed out and the call was denied");
      expect(h.stderr.some((line) => line.includes("the approval timed out"))).toBe(true);

      // A late allow is absorbed: no error, no second run, nothing reported as unsolicited.
      h.respond(ask.id, { result: { outcome: { outcome: "selected", optionId: ACP_PERMISSION_OPTION_IDS.allowOnce } } });
      // Lines are started in order, so once a later request is answered the late answer has been handled.
      await h.newSession();
      expect(h.stderr.some((line) => line.includes("unexpected response"))).toBe(false);
      expect(existsSync(marker)).toBe(false);
    } finally {
      await h.end();
    }
  }, TIMEOUT_MS);

  test("an answer inside the cap is applied as before", async () => {
    const h = shellHarness({
      rounds: [toolRound("x1", "shell_exec", { command: "touch did-run" }), textRound("done")],
      serverOptions: { permissionTimeoutMs: 10_000 },
    });
    try {
      await h.initialize();
      const { sessionId } = await h.newSession();
      const promptId = h.prompt(sessionId, "go");
      const ask = await h.waitFor((f) => f.method === ACP_CLIENT_METHODS.sessionRequestPermission);
      h.respond(ask.id, { result: { outcome: { outcome: "selected", optionId: ACP_PERMISSION_OPTION_IDS.allowOnce } } });
      const reply = await h.waitFor((f) => f.id === promptId && f.method === undefined);
      expect(reply.result?.["stopReason"]).toBe("end_turn");
      expect(h.frames.some((f) => f.method === ACP_CANCEL_REQUEST_METHOD)).toBe(false);
      expect(JSON.stringify(callsOf(h.frames, "shell_exec").updates)).not.toContain("not approved by the user");
      expect(JSON.stringify(h.frames)).not.toContain("the approval timed out");
    } finally {
      await h.end();
    }
  }, TIMEOUT_MS);
});
