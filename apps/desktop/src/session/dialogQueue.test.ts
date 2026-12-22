import { describe, expect, test } from "bun:test";
import type { AskUserRequest, PermissionRequest } from "../acp/types";
import { CHILD_PERMISSION } from "./childChannel.fixture";
import { DialogQueue } from "./dialogQueue";

const perm = (sessionId: string): PermissionRequest => ({ sessionId, toolCall: { toolCallId: "c" }, options: [] });
const ask = (sessionId: string): AskUserRequest => ({ sessionId, question: "?" });
const tick = () => new Promise<void>((r) => setTimeout(r, 0));

describe("DialogQueue", () => {
  test("dialogs queue on their own session; only that session's are put on screen", () => {
    const q = new DialogQueue();
    void q.permission("a", perm("a"));
    void q.ask("b", ask("b"));
    void q.permission("b", perm("b"));
    expect(q.forSession("a").permissions).toHaveLength(1);
    expect(q.forSession("a").asks).toHaveLength(0);
    expect(q.forSession("b").permissions).toHaveLength(1);
    expect(q.forSession("b").asks).toHaveLength(1);
    expect(q.forSession(null).permissions).toHaveLength(0);
    expect([...q.waiting()]).toEqual([["a", "permission"], ["b", "questionAndPermission"]]);
    q.answerPermission(q.forSession("b").permissions[0]!, { outcome: "cancelled" });
    expect(q.waiting().get("b")).toBe("question");
    q.answerAsk(q.forSession("b").asks[0]!, { outcome: "cancelled" });
    expect(q.waiting().has("b")).toBe(false);
  });

  test("requestIds lists the keryx request ids behind one session's open dialogs, as strings (slice 5 catch-up)", () => {
    const q = new DialogQueue();
    void q.permission("a", perm("a"), "acp-agent-1");
    void q.ask("a", ask("a"), 7);
    void q.permission("a", perm("a"));
    void q.permission("b", perm("b"), "acp-agent-2");
    expect(q.requestIds("a")).toEqual(["acp-agent-1", "7"]);
    q.dropRequest("a", "acp-agent-1");
    expect(q.requestIds("a")).toEqual(["7"]);
    expect(q.requestIds("none")).toEqual([]);
  });

  test("a turn that ends drops its session's dialogs as cancelled, and only those", async () => {
    const q = new DialogQueue();
    const late = q.permission("a", perm("a"));
    const lateAsk = q.ask("a", ask("a"));
    const other = q.permission("b", perm("b"));
    let otherDone = false;
    void other.then(() => (otherDone = true));
    q.dropSession("a");
    expect(await late).toEqual({ outcome: "cancelled" });
    expect(await lateAsk).toEqual({ outcome: "cancelled" });
    await tick();
    expect(otherDone).toBeFalse();
    expect([...q.waiting()]).toEqual([["b", "permission"]]);
  });

  test("an answer settles the request once; a later drop does not answer it again", async () => {
    const q = new DialogQueue();
    const p = q.permission("a", perm("a"));
    const [pending] = q.forSession("a").permissions;
    q.answerPermission(pending!, { outcome: "selected", optionId: "allow" });
    q.dropSession("a");
    q.answerPermission(pending!, { outcome: "cancelled" });
    expect(await p).toEqual({ outcome: "selected", optionId: "allow" });
    expect(q.waiting().size).toBe(0);
  });

  test("dropAll cancels everything and reports the change", async () => {
    let changes = 0;
    const q = new DialogQueue(() => changes++);
    const a = q.ask("a", ask("a"));
    const b = q.permission("b", perm("b"));
    q.dropAll();
    expect(await a).toEqual({ outcome: "cancelled" });
    expect(await b).toEqual({ outcome: "cancelled" });
    expect(changes).toBe(3);
    q.dropAll();
    expect(changes).toBe(3);
  });
});

describe("a managed child's permission dialog (child channel §2.4, §7.3)", () => {
  test("outlives the end or stop of the parent's turn; that turn's own dialogs go", async () => {
    const q = new DialogQueue();
    const child = q.permission("s1", CHILD_PERMISSION, "acp-agent-3");
    const own = q.permission("s1", perm("s1"), "acp-agent-4");
    const question = q.ask("s1", ask("s1"), "acp-agent-5");
    q.dropTurn("s1");
    expect(await own).toEqual({ outcome: "cancelled" });
    expect(await question).toEqual({ outcome: "cancelled" });
    const { permissions } = q.forSession("s1");
    expect(permissions.map((p) => p.requestId)).toEqual(["acp-agent-3"]);
    q.answerPermission(permissions[0]!, { outcome: "selected", optionId: "allow_once" });
    expect(await child).toEqual({ outcome: "selected", optionId: "allow_once" });
  });

  test("closes when keryx withdraws it ($/cancel_request), whichever session holds it", async () => {
    const q = new DialogQueue();
    const child = q.permission("s1", CHILD_PERMISSION, "acp-agent-3");
    const other = q.permission("s2", perm("s2"), "acp-agent-4");
    q.dropRequestId("acp-agent-3");
    expect(await child).toEqual({ outcome: "cancelled" });
    expect(q.forSession("s1").permissions).toHaveLength(0);
    expect(q.forSession("s2").permissions).toHaveLength(1);
    q.dropRequestId("no-such-request");
    expect(q.forSession("s2").permissions).toHaveLength(1);
    q.dropSession("s2");
    expect(await other).toEqual({ outcome: "cancelled" });
  });

  test("goes when keryx releases the session", async () => {
    const q = new DialogQueue();
    const child = q.permission("s1", CHILD_PERMISSION, "acp-agent-3");
    q.dropSession("s1");
    expect(await child).toEqual({ outcome: "cancelled" });
  });
});

describe("a standing question (the assistant's done card)", () => {
  const standing = (sessionId: string): AskUserRequest => ({ ...ask(sessionId), _meta: { keryx: { standing: true } } });

  test("outlives the turns that run meanwhile, and goes when it is answered, withdrawn or its session released", async () => {
    const q = new DialogQueue();
    const card = q.ask("s1", standing("s1"), "acp-agent-1");
    const own = q.ask("s1", ask("s1"), "acp-agent-2");
    q.dropTurn("s1");
    expect(await own).toEqual({ outcome: "cancelled" });
    expect(q.forSession("s1").asks.map((a) => a.requestId)).toEqual(["acp-agent-1"]);
    q.answerAsk(q.forSession("s1").asks[0]!, { outcome: "answered", answers: ["Continue"] });
    expect(await card).toEqual({ outcome: "answered", answers: ["Continue"] });
    const withdrawn = q.ask("s1", standing("s1"), "acp-agent-3");
    q.dropRequestId("acp-agent-3");
    expect(await withdrawn).toEqual({ outcome: "cancelled" });
    const released = q.ask("s1", standing("s1"), "acp-agent-4");
    q.dropSession("s1");
    expect(await released).toEqual({ outcome: "cancelled" });
  });

  test("never hides a question a turn waits on", () => {
    const q = new DialogQueue();
    void q.ask("s1", standing("s1"), "acp-agent-1");
    void q.ask("s1", ask("s1"), "acp-agent-2");
    void q.ask("s1", ask("s1"), "acp-agent-3");
    expect(q.forSession("s1").asks.map((a) => a.requestId)).toEqual(["acp-agent-2", "acp-agent-3", "acp-agent-1"]);
  });
});
