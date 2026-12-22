import { describe, expect, test } from "bun:test";
import { shellTurnOrigin } from "./hub-turn-origin";

describe("shellTurnOrigin: what started a turn of the full-screen shell", () => {
  test("only a line a person typed at this terminal is the operator's", () => {
    expect(shellTurnOrigin({ origin: "operator", source: undefined, agentShaped: false })).toBe("operator");
  });

  test("a task notification, a bus wake, another agent's line, a Telegram line and a Hub message are automatic", () => {
    expect(shellTurnOrigin({ origin: "task-notification", source: undefined, agentShaped: false })).toBe("automatic");
    expect(shellTurnOrigin({ origin: "bus-message", source: undefined, agentShaped: false })).toBe("automatic");
    expect(shellTurnOrigin({ origin: "agent-message", source: undefined, agentShaped: true })).toBe("automatic");
    expect(shellTurnOrigin({ origin: "operator", source: undefined, agentShaped: true })).toBe("automatic");
    expect(shellTurnOrigin({ origin: "operator", source: "tg", agentShaped: false })).toBe("automatic");
    expect(shellTurnOrigin({ origin: "operator", source: "hub", agentShaped: false })).toBe("automatic");
  });
});
