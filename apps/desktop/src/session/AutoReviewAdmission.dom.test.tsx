import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

test("Auto admission handles acknowledgement, refusal, timeout and disconnect", () => {
  const fixture = fileURLToPath(new URL("./autoReviewAdmission.fixture.tsx", import.meta.url));
  try { expect(execFileSync(process.execPath, [fixture], { timeout: 90_000, stdio: "pipe" }).toString()).toContain("auto admission scenarios complete"); }
  catch (error) {
    const failed = error as { stderr?: Buffer; stdout?: Buffer; message: string };
    throw new Error(`${failed.message}\n${failed.stderr?.toString() ?? ""}${failed.stdout?.toString() ?? ""}`);
  }
});
