import { expect, test } from "bun:test";
import { captureConsole } from "./capture-console";

test("captureConsole returns what a step printed and its exit code, and puts the console back", async () => {
  // Bun ignores an exit code set back to undefined, so there is one to put back.
  process.exitCode = 0;
  const before = { log: console.log, info: console.info, warn: console.warn, error: console.error, exitCode: process.exitCode };
  const run = await captureConsole(async () => {
    console.log("a", 1);
    console.info("b");
    console.warn("c");
    console.error("d");
    process.exitCode = 2;
  });
  expect(run).toEqual({ stdout: "a 1\nb", stderr: "c\nd", exitCode: 2 });
  expect(await captureConsole(() => Promise.reject(new Error("broke")))).toEqual({ stdout: "", stderr: "broke", exitCode: 1 });
  expect({ log: console.log, info: console.info, warn: console.warn, error: console.error, exitCode: process.exitCode }).toEqual(before);
});
