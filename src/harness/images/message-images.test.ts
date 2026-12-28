import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { readStoredImages } from "../../lib/stored-images";
import type { MessageImage, NormalizedError, NormalizedEvent, NormalizedMessage, NormalizedRequest, ProviderPort } from "../provider/types";
import { keepImage, type OpenedImage, withMessageImages } from "./message-images";
import { PNG } from "./sample-images.test-support";

const opened: OpenedImage = { mime: "image/png", bytes: PNG, width: 37, height: 21 };
const PNG_BASE64 = Buffer.from(PNG).toString("base64");
let dir: string;
beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), "message-images-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("keepImage", () => {
  test("copies the picture into the session's folder once, readable by the owner only", async () => {
    const kept = await keepImage(opened, dir);
    expect(kept.data).toBeUndefined();
    expect(path.dirname(kept.path!)).toBe(path.join(dir, "tool-output"));
    expect(statSync(kept.path!).mode & 0o777).toBe(0o600);
    expect(await keepImage(opened, dir)).toEqual(kept);
  });

  test("holds the bytes itself when there is no folder, or it cannot be written", async () => {
    writeFileSync(path.join(dir, "tool-output"), "a file in the way");
    for (const folder of [undefined, dir]) expect(await keepImage(opened, folder)).toEqual({ mime: "image/png", width: 37, height: 21, data: PNG_BASE64 });
  });
});

test("a stored reference that keryx did not write is dropped", async () => {
  const kept = await keepImage(opened, dir);
  expect(readStoredImages([kept, { ...kept, path: "/etc/passwd" }, { ...kept, path: undefined }, { ...kept, mime: "text/html" }, null])).toEqual([kept]);
  expect(readStoredImages([])).toBeUndefined();
  expect(readStoredImages("x")).toBeUndefined();
});

/** A provider that keeps what it was sent and answers with the next of `errors`, or "ok". */
function recorder(...errors: (NormalizedError | undefined)[]): { provider: ProviderPort; sent: NormalizedRequest[] } {
  const sent: NormalizedRequest[] = [];
  const provider: ProviderPort = {
    describe: () => { throw new Error("not asked here"); },
    async *stream(request, { attemptId }) {
      sent.push(request);
      const error = errors.shift();
      yield error === undefined
        ? { kind: "text_delta", text: "ok", sequence: 0, attemptId }
        : { kind: "provider_error", error, sequence: 0, attemptId };
    },
  };
  return { provider, sent };
}

const result = (images: MessageImage[], id = "c1"): NormalizedMessage => ({ role: "tool", content: "Picture", toolCallId: id, images });

async function run(provider: ProviderPort, messages: NormalizedMessage[], modelId = "m"): Promise<NormalizedEvent[]> {
  const request: NormalizedRequest = {
    providerId: "p", modelId, systemInstruction: "", messages, budget: { maxOutputTokens: 1, runReservation: 1 }, stream: true, requestId: "r", parentRunId: "run",
  };
  const events: NormalizedEvent[] = [];
  for await (const event of withMessageImages(provider).stream(request, { attemptId: "a" })) events.push(event);
  return events;
}

describe("withMessageImages", () => {
  const refusal = (message: string): NormalizedError => ({ kind: "invalid_request", retryable: false, message });

  test("loads the bytes for the request and leaves the history alone", async () => {
    const { provider, sent } = recorder();
    const history = [result([await keepImage(opened, dir)])];
    await run(provider, history);
    expect(sent[0]!.messages[0]!.images![0]!.data).toBe(PNG_BASE64);
    expect(history[0]!.images![0]!.data).toBeUndefined();
  });

  test("a request without pictures is passed on as the same object", async () => {
    const { provider, sent } = recorder();
    const messages: NormalizedMessage[] = [{ role: "user", content: "hi" }];
    await run(provider, messages);
    expect(sent[0]!.messages).toBe(messages);
  });

  test("a copy that is gone or was changed is replaced by a line of text", async () => {
    const gone = await keepImage(opened, dir);
    rmSync(gone.path!);
    const { provider, sent } = recorder();
    await run(provider, [result([gone])]);
    writeFileSync(gone.path!, Buffer.concat([PNG, Buffer.from("x")]));
    await run(provider, [result([gone])]);
    for (const { messages } of sent) {
      expect(messages[0]!.images).toBeUndefined();
      expect(messages[0]!.content).toContain("no longer attached");
    }
  });

  test("old pictures leave ten at a time above twenty", async () => {
    const image = await keepImage(opened, undefined);
    const attached = async (count: number): Promise<number> => {
      const { provider, sent } = recorder();
      await run(provider, Array.from({ length: count }, (_, at) => result([image], `c${at}`)));
      expect(sent[0]!.messages.at(-1)!.images).toHaveLength(1);
      return sent[0]!.messages.filter((message) => message.images !== undefined).length;
    };
    expect(await attached(20)).toBe(20);
    expect(await attached(21)).toBe(11);
    expect(await attached(30)).toBe(20);
    expect(await attached(31)).toBe(11);
  });

  test("a refused request is sent again without pictures, and only a model that takes none is remembered", async () => {
    const image = await keepImage(opened, undefined);
    const unclear = recorder(refusal("bad request"));
    expect((await run(unclear.provider, [result([image])], "unclear")).map((event) => event.kind)).toEqual(["text_delta"]);
    expect(unclear.sent[1]!.messages[0]!.content).toContain("did not accept it");
    await run(unclear.provider, [result([image])], "unclear");
    expect(unclear.sent[2]!.messages[0]!.images).toHaveLength(1);

    const blind = recorder({ kind: "invalid_request", retryable: false, message: "No endpoints found that support image input" });
    await run(blind.provider, [result([image])], "blind");
    await run(blind.provider, [result([image])], "blind");
    expect(blind.sent.map(({ messages }) => messages[0]!.images !== undefined)).toEqual([true, false, false]);
  });

  test("other failures reach the caller as they are", async () => {
    const image = await keepImage(opened, undefined);
    const failures: NormalizedError[] = [
      { kind: "context_overflow", retryable: false, message: "" },
      { kind: "authentication", retryable: false, message: "bad key" },
      { kind: "invalid_request", retryable: false, message: "no such model", detail: { modelNotFound: true } },
    ];
    for (const error of failures) {
      const { provider, sent } = recorder(error);
      expect((await run(provider, [result([image])]))[0]!.error).toEqual(error);
      expect(sent).toHaveLength(1);
    }
  });
});
