/** What a step run in this process printed, and the exit code it set. */
export type CapturedRun = { stdout: string; stderr: string; exitCode: number };

/**
 * Runs `step` with console output and the exit code captured, then restores both. Nothing is spawned, so the step runs
 * the code of this build, not an installed one. A step that throws ends as exit 1 with the message on stderr.
 */
export async function captureConsole(step: () => Promise<void>): Promise<CapturedRun> {
  const out: string[] = [];
  const err: string[] = [];
  const original = { log: console.log, info: console.info, warn: console.warn, error: console.error, exitCode: process.exitCode };
  const join = (parts: unknown[]): string => parts.map((part) => (typeof part === "string" ? part : String(part))).join(" ");
  console.log = (...parts: unknown[]) => void out.push(join(parts));
  console.info = (...parts: unknown[]) => void out.push(join(parts));
  console.warn = (...parts: unknown[]) => void err.push(join(parts));
  console.error = (...parts: unknown[]) => void err.push(join(parts));
  process.exitCode = 0;
  try {
    await step();
    return { stdout: out.join("\n"), stderr: err.join("\n"), exitCode: typeof process.exitCode === "number" ? process.exitCode : 0 };
  } catch (error) {
    err.push(error instanceof Error ? error.message : String(error));
    return { stdout: out.join("\n"), stderr: err.join("\n"), exitCode: 1 };
  } finally {
    console.log = original.log;
    console.info = original.info;
    console.warn = original.warn;
    console.error = original.error;
    process.exitCode = original.exitCode;
  }
}
