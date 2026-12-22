// Runs code with the spend ledger on, over a temp data folder, for a suite whose subject takes neither as a seam.

import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { SPEND_LEDGER_ENV, spendDirPath, type SpendLine } from "./spend-ledger";

/** The lines `run` left in the ledger, in the order they were written. */
export async function spendLinesOf(run: () => Promise<unknown>): Promise<SpendLine[]> {
  const data = mkdtempSync(path.join(tmpdir(), "keryx-spend-lines-"));
  const set = { [SPEND_LEDGER_ENV]: "1", KERYX_DATA_DIR: data };
  const before = Object.fromEntries(Object.keys(set).map((name) => [name, process.env[name]]));
  Object.assign(process.env, set);
  try {
    await run();
    const dir = spendDirPath();
    let names: string[] = [];
    try {
      names = readdirSync(dir).sort();
    } catch {
      // Nothing was recorded.
    }
    return names.flatMap((name) => readFileSync(path.join(dir, name), "utf8").split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as SpendLine));
  } finally {
    for (const [name, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(data, { recursive: true, force: true });
  }
}
