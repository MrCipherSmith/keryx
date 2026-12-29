// `keryx folio` against the real Hub application in this process, over the transport the command uses.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { HubFolio } from "../hub/folios/wire";
import { agentToken, bearer, createSyncHarness, operatorToken, origin, type SyncHarness } from "../hub/session-sync/hub-harness.test-support";
import { folioRun, type FolioDeps } from "./folio";

let hub: SyncHarness, dir: string, projectId: string, token: string;
beforeAll(async () => {
  hub = createSyncHarness({ prefix: "folio-command-" });
  dir = mkdtempSync(path.join(tmpdir(), "folio-command-files-"));
  const made = (await (await hub.call("/hub/v1/projects", "POST", { ...bearer(operatorToken), "Idempotency-Key": "p" }, { name: "P" })).json()) as { id?: string; project?: { id: string } };
  projectId = made.id ?? made.project!.id;
  token = (await hub.createValue(await hub.signIn())).value;
  writeFileSync(path.join(dir, "plan.html"), "<title>\n Q1 &amp; Q2 &amp;lt; </title><p>1");
});
afterAll(() => { hub.close(); rmSync(dir, { recursive: true, force: true }); });

async function folio(args: string[], over: FolioDeps = {}) {
  const out: string[] = [], err: string[] = [];
  const code = await folioRun(args, {
    cwd: dir, env: { TOKEN: token }, isTerminal: false,
    resolveBinding: async () => ({ url: origin, projectId, tokenEnv: "TOKEN", mode: "off" }),
    fetch: async (input, init) => hub.app.fetch(new Request(input, init)),
    write: (line) => void out.push(line), writeError: (line) => void err.push(line), ...over,
  });
  const text = out.join("\n");
  return { code, text, err: err.join("\n"), json: args.includes("--json") ? (JSON.parse(text) as { folio: HubFolio; folios: HubFolio[]; refusal?: { reason: string } }) : undefined };
}
const status = async (url: string) => (await hub.app.fetch(new Request(url))).status;

test("publishes privately, shares by link after a confirmation, takes the link back and unpublishes", async () => {
  const made = await folio(["publish", "plan.html", "--json"]);
  expect(made.code).toBe(0);
  expect(made.json!.folio).toMatchObject({ name: "plan.html", title: "Q1 & Q2 &lt;", access: "private" });
  const { id } = made.json!.folio;

  expect((await folio(["access", id, "link", "--json"])).json!.refusal!.reason).toBe("confirmation-required");
  expect((await folio(["access", id, "link", "--json"], { isTerminal: true, confirm: async () => false })).json!.refusal!.reason).toBe("declined");
  const shared = (await folio(["access", id, "link", "--yes", "--json"])).json!.folio;
  expect(await status(shared.url)).toBe(200);

  // The published copy is open by link, so new content asks as well, though no --access was given.
  expect((await folio(["publish", "plan.html", "--json"])).json!.refusal!.reason).toBe("confirmation-required");
  expect((await folio(["publish", "plan.html", "--json"], { isTerminal: true, confirm: async () => false })).json!.refusal!.reason).toBe("declined");
  const updated = await folio(["publish", "plan.html"], { isTerminal: true, confirm: async () => true });
  expect(updated.text).toContain("Updated");
  expect(updated.text).toContain(shared.url);
  expect(updated.text).toContain("Anyone who has the link");
  expect((await folio(["list", "--json"])).json!.folios.map((f) => [f.id, f.version])).toEqual([[id, 2]]);
  expect((await folio(["publish", "plan.html", "--yes", "--json"])).json!.folio).toMatchObject({ version: 3, access: "link" });

  expect((await folio(["access", id, "hub"])).code).toBe(0);
  expect(await status(shared.url)).toBe(404);
  expect((await folio(["access", id, "private"])).code).toBe(0);
  const operator: FolioDeps = { env: { TOKEN: operatorToken } };
  const seen = (await folio(["list"], operator)).text;
  expect(seen).toContain(id);
  expect(seen).not.toContain("plan.html");
  expect(seen).not.toContain("Q1");
  expect((await folio(["unpublish", id], operator)).code).toBe(0);
  expect((await folio(["list"])).text).toContain("No folio");
});

test("refuses with a reason and sends nothing it should not", async () => {
  writeFileSync(path.join(dir, "bad.html"), Buffer.from([0xff, 0xfe, 0x00]));
  const reason = async (args: string[], over?: FolioDeps) => { const r = await folio([...args, "--json"], over); expect(r.code).toBe(1); return r.json!.refusal!.reason; };
  const offline: FolioDeps = { fetch: async () => { throw new Error("no request expected"); } };
  expect(await reason(["publish", "plan.md"], offline)).toBe("not-a-folio");
  expect(await reason(["publish", "missing.html"], offline)).toBe("unreadable-file");
  expect(await reason(["publish", "bad.html"], offline)).toBe("not-text");
  expect(await reason(["publish", "plan.html", "--access", "world"], offline)).toBe("usage");
  expect(await reason(["publish", "plan.html", "--access", "link"], offline)).toBe("confirmation-required");
  expect(await reason(["publish", "plan.html"], { ...offline, resolveBinding: async () => undefined })).toBe("not-connected");
  expect(await reason(["publish", "plan.html"], { env: {} })).toBe("token-missing");
  expect(await reason(["publish", "plan.html"], { env: { TOKEN: agentToken } })).toBe("human-required");
  expect(await reason(["unpublish", "nope"])).toBe("not-found");
});
