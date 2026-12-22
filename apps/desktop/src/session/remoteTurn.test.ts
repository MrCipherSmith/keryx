import { describe, expect, test } from "bun:test";
import type { SessionUpdate } from "../acp/types";
import { PROJECT_REPLY_TURN, readRemoteTurn, remoteTurnMessageId, sameRemoteTurn, sourceMark } from "./remoteTurn";

describe("the assistant's project-reply turn", () => {
  test("keryx's project_turn is a remote turn of its own source, ended only by its own finished", () => {
    const started = readRemoteTurn({ sessionUpdate: PROJECT_REPLY_TURN, phase: "started", turnId: "t-1" } as unknown as SessionUpdate);
    expect(started).toEqual({ phase: "started", turn: { source: "project", turnId: "t-1" } });
    expect(sameRemoteTurn(started!.turn, { source: "hub", turnId: "t-1" })).toBe(false);
    expect(sameRemoteTurn(started!.turn, { source: "project", turnId: "t-1" })).toBe(true);
    expect(remoteTurnMessageId(started!.turn)).toBe("project:t-1");
    expect(sourceMark("project")).toBe("Reply from a project session");
    expect(readRemoteTurn({ sessionUpdate: PROJECT_REPLY_TURN, phase: "begun", turnId: "t-1" } as unknown as SessionUpdate)).toBeNull();
  });
});

describe("the mark of a message another side sent", () => {
  test("each known source has its own wording", () => {
    expect(sourceMark("telegram")).toBe("Via Telegram");
    expect(sourceMark("hub")).toBe("Via Team Hub");
    // Flow 542 (review r1 F-024): a text the operator's assistant chat sent to this session.
    expect(sourceMark("assistant")).toBe("From the assistant");
  });

  test("no source and a source this window does not know get no mark, never the Team Hub's", () => {
    expect(sourceMark(undefined)).toBeNull();
    expect(sourceMark("slack")).toBeNull();
    expect(sourceMark("")).toBeNull();
    expect(sourceMark("toString")).toBeNull(); // an inherited property is not a source
  });
});
