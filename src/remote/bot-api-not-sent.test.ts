// Which failed sends Telegram certainly never had: only those where no connection was made. A lost answer may hide a
// message that arrived. The error names and codes are the ones Bun gives for each case.

import { expect, test } from "bun:test";
import { createHttpBotApi } from "./bot-api-http";
import { mayHaveArrived } from "./types";

async function failure(answer: Error | Response): Promise<unknown> {
  const fetchImpl = (async () => {
    if (answer instanceof Error) throw answer;
    return answer;
  }) as unknown as typeof fetch;
  return createHttpBotApi({ token: "123:test", fetchImpl }).sendMessage({ chatId: 1, text: "x" }).then(
    () => undefined,
    (error: unknown) => error,
  );
}
const thrown = (name: string, code: string | number): Error => Object.assign(new Error("failed"), { name, code });
const refusal = (status: number): Response => Response.json({ ok: false, description: "no" }, { status });

test("no connection was certainly not sent; a dropped one, a timeout and a 5xx may have been; a 4xx was not", async () => {
  for (const code of ["ConnectionRefused", "ENOTFOUND"]) expect(await failure(thrown("TypeError", code))).toMatchObject({ kind: "network", notSent: true });
  for (const [answer, arrived] of [
    [thrown("TypeError", "ConnectionRefused"), false],
    [thrown("TypeError", "ECONNRESET"), true],
    [thrown("TimeoutError", 23), true],
    [new Response("not json", { status: 200 }), true],
    [refusal(502), true],
    [refusal(429), false],
    [refusal(400), false],
  ] as const) {
    expect({ answer: String(answer), arrived: mayHaveArrived(await failure(answer)) }).toEqual({ answer: String(answer), arrived });
  }
});
