import { expect, test } from "bun:test";
import type { ProviderPort } from "../harness/provider/types";
import { harness } from "./server-harness.test-helpers";

test("Side answers while main is in flight with no tools or main transcript changes", async () => {
  const main = Promise.withResolvers<void>();
  const started = Promise.withResolvers<void>();
  const firstSide = Promise.withResolvers<void>();
  const firstSideStarted = Promise.withResolvers<void>();
  const calls: string[] = [];
  const provider: ProviderPort = {
    describe: () => ({ descriptor: { providerId: "test" }, capabilities: {
      streaming: true, toolCalls: true, parallelToolCalls: false, structuredOutput: false,
      reasoningMetadata: false, promptCaching: false, vision: false, tokenCounting: false, modelListing: false,
    } }),
    async *stream(request, { attemptId }) {
      const text = request.messages.at(-1)?.content ?? "";
      const side = text.includes("## Side question");
      calls.push(side ? text.split("\n").at(-1) ?? "" : text);
      if (side && text.endsWith("First?")) { firstSideStarted.resolve(); await firstSide.promise; }
      if (text === "Main work") { started.resolve(); await main.promise; }
      const answer = side && text.includes("Main work") && !request.tools?.length ? "Side reply" : "Main reply";
      if (text === "Follow up" && request.messages.some(m => m.content.includes("First?"))) throw new Error("Side leaked into history");
      yield { sequence: 0, attemptId, kind: "text_delta", text: answer };
      yield { sequence: 1, attemptId, kind: "model_end", finishReason: "stop" };
    },
  };
  const h = harness({ profile: "shell", provider });
  const reply = (id: number) => h.waitFor(f => f.id === id);
  try {
    const init = await reply(h.request("initialize", { protocolVersion: 1, clientCapabilities: {} }));
    const opened = await reply(h.request("session/new", { cwd: h.projectDir, mcpServers: [] }));
    const sessionId = opened.result?.sessionId;
    expect(typeof sessionId).toBe("string");
    const prompt = (text: string) => h.request("session/prompt", { sessionId, prompt: [{ type: "text", text }] });
    const side = (question: string) => h.request("_keryx/side_question", { sessionId, question });
    expect(JSON.stringify(init.result)).toContain("_keryx/side_question");
    // An idle held session answers too (the assistant's project_session_ask), and starts no turn.
    expect((await reply(side("Not busy"))).result).toEqual({ answer: "Main reply" });
    expect(calls).toEqual(["Not busy"]);
    calls.length = 0;
    expect((await reply(h.request("_keryx/side_question", { sessionId: "no-such-session", question: "Hi?" }))).error).toBeDefined();
    const primary = prompt("Main work");
    await started.promise;
    const first = side("First?");
    const second = side("Second?");
    expect((await reply(side("  "))).error).toBeDefined();
    await firstSideStarted.promise;
    expect(calls).toEqual(["Main work", "First?"]);
    firstSide.resolve();
    expect((await reply(first)).result).toEqual({ answer: "Side reply" });
    expect((await reply(second)).result).toEqual({ answer: "Side reply" });
    expect(calls).toEqual(["Main work", "First?", "Second?"]);
    expect(h.frames.some(f => f.id === primary || f.params?.update?.content?.text === "Side reply")).toBe(false);
    main.resolve();
    expect((await reply(primary)).result?.stopReason).toBe("end_turn");
    expect((await reply(prompt("Follow up"))).result?.stopReason).toBe("end_turn");
  } finally {
    firstSide.resolve();
    main.resolve();
    await h.end();
  }
});
