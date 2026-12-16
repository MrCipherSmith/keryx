import { expect, test } from "bun:test";
import appPackage from "../../package.json";
import { RpcError } from "../acp/client";
import { CLIENT_INFO, isBusyRefusal, isProfileUsageExit, stopReasonNotice } from "./clientRules";

// Review r1 F-060: the project session and the assistant chat share these rules.
test("the client version is the app's own", () => {
  expect(CLIENT_INFO).toEqual({ name: "keryx-desktop", title: "Keryx", version: appPackage.version });
});

test("a session-busy RPC error is a busy refusal; other errors are not", () => {
  expect(isBusyRefusal(new RpcError(-32600, "busy", { condition: "session-busy" }))).toBe(true);
  expect(isBusyRefusal(new RpcError(-32600, "other", { condition: "opening" }))).toBe(false);
  expect(isBusyRefusal(new Error("session-busy"))).toBe(false);
});

test("each stop reason earns its notice and an ordinary end earns none", () => {
  expect(stopReasonNotice("max_tokens")).toEqual({ level: "warn", text: "Stopped: the model hit its token limit." });
  expect(stopReasonNotice("max_turn_requests")?.level).toBe("warn");
  expect(stopReasonNotice("refusal")?.text).toBe("The model refused to continue.");
  expect(stopReasonNotice("cancelled")).toEqual({ level: "info", text: "Stopped." });
  expect(stopReasonNotice("end_turn")).toBeNull();
  expect(stopReasonNotice(undefined)).toBeNull();
});

test("a --profile usage exit is told from a plain crash", () => {
  expect(isProfileUsageExit({ code: 2, stderrTail: "" })).toBe(true);
  expect(isProfileUsageExit({ code: 1, stderrTail: "unknown value 'assistant' for --profile" })).toBe(true);
  expect(isProfileUsageExit({ code: 1, stderrTail: "segfault" })).toBe(false);
});
