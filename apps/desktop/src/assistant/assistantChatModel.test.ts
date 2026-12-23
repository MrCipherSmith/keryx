import { expect, test } from "bun:test";
import appPackage from "../../package.json";
import { readFileSync } from "node:fs";
import {
  assistantInitializeParams,
  composerBlock,
  exitStatus,
  isProfileUsageError,
  servesAssistantChat,
} from "./assistantChatModel";

test("initialize sends the interaction capabilities and the send-to-project flag", () => {
  const keryx = assistantInitializeParams().clientCapabilities._meta.keryx;
  expect(keryx).toMatchObject({ askUser: true, operatorCards: true, assistantSendToProject: true, assistantProjectReplies: true, assistantSetSessionModel: true, assistantSessionControl: true });
  // Project-only capabilities stay off: the chat has no terminal, review or children surface.
  expect(Object.keys(keryx).sort()).toEqual(["askUser", "assistantIncoming", "assistantProjectReplies", "assistantSendTargetSession", "assistantSendToProject", "assistantSessionControl", "assistantSetSessionModel", "operatorCards"]);
});

// Review r1 F-077: keryx reports the profile it was given, so `shell` is a keryx without the assistant tools.
test("only the assistant profile serves the chat; a shell, an editor or a missing profile does not", () => {
  expect(servesAssistantChat({ protocolVersion: 1, _meta: { keryx: { profile: "assistant" } } })).toBe(true);
  expect(servesAssistantChat({ protocolVersion: 1, _meta: { keryx: { profile: "shell" } } })).toBe(false);
  expect(servesAssistantChat({ protocolVersion: 1, _meta: { keryx: { profile: "editor" } } })).toBe(false);
  expect(servesAssistantChat({ protocolVersion: 1 })).toBe(false);
  expect(servesAssistantChat(null)).toBe(false);
});

test("AC16: a --profile usage error before initialize reads as a keryx too old for the chat", () => {
  const usage = { code: 2, stderrTail: "error: unknown value 'assistant' for --profile" };
  expect(isProfileUsageError(usage)).toBe(true);
  expect(exitStatus(usage, false)).toEqual({ kind: "tooOld", found: null });
  expect(isProfileUsageError({ code: 1, stderrTail: "Usage: keryx acp [--profile <editor|shell>]" })).toBe(true);
});

test("AC16: any exit after initialize, or a plain crash, reads as an exit with its code and message", () => {
  expect(exitStatus({ code: 2, stderrTail: "invalid value" }, true)).toEqual({ kind: "exited", code: 2, detail: "invalid value" });
  expect(exitStatus({ code: 1, stderrTail: " segfault \n" }, false)).toEqual({ kind: "exited", code: 1, detail: "segfault" });
  expect(isProfileUsageError({ code: null, stderrTail: "" })).toBe(false);
});

test("the composer says why it cannot send in every state but a ready chat with a session", () => {
  expect(composerBlock({ kind: "ready" }, "s1")).toBeNull();
  expect(composerBlock({ kind: "ready" }, null)).not.toBeNull();
  expect(composerBlock({ kind: "connecting" }, "s1")).toContain("Starting");
  expect(composerBlock({ kind: "tooOld", found: null }, "s1")).toContain("Update keryx");
  expect(composerBlock({ kind: "exited", code: 1, detail: "" }, "s1")).toContain("Restart");
  expect(composerBlock({ kind: "detached", owner: "project-2" }, "s1")).toContain("another window");
});

// Review r1 F-051: the profile the chat accepts is one keryx knows.
test("the profile the chat serves is one of keryx's profiles", () => {
  const source = readFileSync(new URL("../../../../src/acp/profile.ts", import.meta.url), "utf8");
  expect(source).toMatch(/export const ACP_PROFILES[^=]*= \[[^\]]*"assistant"[^\]]*\]/);
});

// Review r1 F-060: the client version comes from the app's package.json, not a literal that nobody bumps.
test("initialize names this app's own version", () => {
  expect(assistantInitializeParams().clientInfo).toEqual({ name: "keryx-desktop", title: "Keryx", version: appPackage.version });
});
