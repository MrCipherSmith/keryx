import { afterEach, expect, test } from "bun:test";
import { busyTurn, createMachineHub, device, plantedApproval, shareShell, type MachineHub } from "./machine-hub.test-support";

let hub: MachineHub | undefined;
afterEach(async () => { await hub?.close(); });

/** Resolves to `settled` when the promise does within the time, else to `pending`. */
const within = (promise: Promise<unknown>, milliseconds: number): Promise<"settled" | "pending"> =>
  Promise.race([promise.then(() => "settled" as const), new Promise<"pending">((resolve) => { setTimeout(() => resolve("pending"), milliseconds); })]);

test("a Hub stop does not wait for a push service that never answers, whether or not the request can be aborted", async () => {
  for (const honoursAbort of [true, false]) {
    let started = 0;
    let aborted = 0;
    hub = await createMachineHub({
      prefix: "hub-push-stop-",
      fetch: (_url, init) => new Promise<Response>((_resolve, reject) => {
        started += 1;
        init.signal?.addEventListener("abort", () => { aborted += 1; if (honoursAbort) reject(init.signal?.reason); });
      }),
    });
    const stopping = hub;
    await device(stopping, stopping.owner);
    await device(stopping, stopping.owner);
    const shell = await shareShell(stopping);
    await shell.update({ ...busyTurn(), context: { phase: "waiting-input", approval: plantedApproval() } });
    // Both pushes are in flight and unanswered: the push queue is not settled.
    expect(await within(stopping.settle(), 50)).toBe("pending");
    expect(started).toBe(2);

    // The Hub's own stop: the one the server runs on a termination signal.
    // A generous deadline: the point is that the stop does not wait for the push service's own ten-second timeout.
    expect(await within(stopping.server.stop(true), 5000)).toBe("settled");
    expect(aborted).toBe(2);
    expect((await stopping.h.app.fetch(new Request("https://hub.example/healthz"))).status).toBe(503);
    hub = undefined;
    stopping.h.close();
  }
});
