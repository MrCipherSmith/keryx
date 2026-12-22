import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import type { MenuDecision } from "../lib/menu-decisions";
import { readMenuApproval } from "./readline-menu-approval";

const mac = process.platform === "darwin" ? test : test.skip;
mac("Desktop consumes one readline confirmation and preserves the next ordinary line", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "keryx-readline-"));
  const input = new PassThrough();
  const rl = createInterface({ input });
  const iterator = rl[Symbol.asyncIterator]();
  const request: MenuDecision = {
    source: "shell", sessionId: "s1", project: "/app", title: "Build", kind: "permission",
    detail: "Allow one build?", options: [{ id: "allow", label: "Allow once" }, { id: "deny", label: "Deny" }],
  };
  try {
    const open = () => readMenuApproval(rl, request, { dir, current: () => true });
    const first = open();
    const root = path.join(dir, "menu-decisions");
    const name = readdirSync(root)[0]!;
    writeOwnerOnlyFileAtomic(path.join(root, name.replace(".json", ".answer.json")), JSON.stringify({ kind: "option", choice: "allow" }));
    expect(await first).toBe("y");
    input.write("continue here\n");
    expect((await iterator.next()).value).toBe("continue here");
    const next = open();
    input.write("n\n");
    expect(await next).toBe("n");
    expect(readdirSync(root).filter(item => /^[0-9a-f-]+\.json$/.test(item))).toEqual([]);
    const closing = open();
    rl.close();
    expect(await closing).toBeUndefined();
  } finally {
    rl.close(); input.destroy(); rmSync(dir, { recursive: true, force: true });
  }
});
