import { describe, expect, it } from "vitest";
// @ts-expect-error The helper is a plain script module of the real-browser scripts and carries no declarations.
import { releaseEach, startFixture } from "./browser-support.mjs";

describe("the start and release helpers of the real-browser scripts", () => {
  it("ends a fixture that is not ready in time and rejects, leaving no process behind", async () => {
    const started = Date.now();
    await expect(startFixture({ command: [process.execPath, "-e", "setInterval(() => undefined, 1000)"], readyMs: 300 })).rejects.toThrow(/fixture-not-ready after 0\.3 s/);
    expect(Date.now() - started).toBeLessThan(10_000);
  });

  it("rejects, without an uncaught error, when the command cannot be spawned", async () => {
    await expect(startFixture({ command: ["keryx-no-such-command"], readyMs: 5_000 })).rejects.toThrow(/fixture did not start/);
  });

  it("does not take a ready line printed after the time ran out", async () => {
    const lateReady = `setTimeout(() => console.log(JSON.stringify({ kind: "trial-ready", root: "/nowhere" })), 600); setInterval(() => undefined, 1000)`;
    await expect(startFixture({ command: [process.execPath, "-e", lateReady], readyMs: 200 })).rejects.toThrow(/fixture-not-ready/);
  });

  it("resolves with the ready line of a fixture that prints it in time", async () => {
    const ready = `console.log(JSON.stringify({ kind: "trial-ready", root: "/nowhere", targets: [] })); setInterval(() => undefined, 1000)`;
    const fixture = await startFixture({ command: [process.execPath, "-e", ready], readyMs: 5_000 });
    expect(fixture.kind).toBe("trial-ready");
    await fixture.stop();
  });

  it("runs every release even when one throws, and names each failure", async () => {
    const ran: string[] = [];
    const failures = await releaseEach([
      ["first", async () => { ran.push("first"); throw new Error("did not close"); }],
      ["second", () => { ran.push("second"); }],
      ["third", () => { ran.push("third"); throw "plain text"; }],
    ]);
    expect(ran).toEqual(["first", "second", "third"]);
    expect(failures).toEqual(["first was not released: did not close", "third was not released: plain text"]);
  });

  it("returns no failure when everything is released", async () => {
    expect(await releaseEach([["only", () => undefined]])).toEqual([]);
  });
});
