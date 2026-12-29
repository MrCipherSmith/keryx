import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHubApplication } from "../server";
import { agentToken, bearer, createSyncHarness, errorCode, operatorToken, origin, type Person, type SyncHarness } from "../session-sync/hub-harness.test-support";
import { FOLIO_MAX_BYTES, folioAccessPath, folioPagePath, folioPath, foliosPath, OWNER_FOLIOS_MAX, type HubFolio, type ListFoliosResponse, type PublishFolioResponse } from "./wire";

let hub: SyncHarness, owner: Person, other: Person, project: string, token: Record<string, string>;

beforeEach(async () => {
  hub = createSyncHarness({ prefix: "hub-folios-", roles: [{ email: "owner@example.com", role: "reviewer" }, { email: "other@example.com", role: "reviewer" }, { email: "boss@example.com", role: "operator" }] });
  const created = await hub.call("/hub/v1/projects", "POST", { ...bearer(operatorToken), "Idempotency-Key": "project" }, { name: "Folios" });
  const body = (await created.json()) as { id?: string; project?: { id: string } };
  project = body.id ?? body.project!.id;
  owner = await hub.signIn();
  other = await hub.signIn({ sub: "human-2", email: "other@example.com" });
  token = bearer((await hub.createValue(owner)).value);
});
afterEach(() => hub.close());

const page = "<!doctype html><title>Plan</title><p>план</p>";
const publish = (headers: Record<string, string>, body: Record<string, unknown> = {}) => hub.call(foliosPath(project), "POST", headers, { name: "plan.html", title: "Plan", html: page, ...body });
async function published(headers: Record<string, string>, body: Record<string, unknown> = {}): Promise<HubFolio> {
  const response = await publish(headers, body);
  expect(response.status).toBeLessThan(300);
  return ((await response.json()) as PublishFolioResponse).folio;
}
const setAccess = async (folio: HubFolio, access: string): Promise<HubFolio> => {
  const response = await hub.call(folioAccessPath(project, folio.id), "POST", token, { access });
  expect(response.status).toBe(200);
  return ((await response.json()) as { folio: HubFolio }).folio;
};
const listed = async (headers: Record<string, string>) => ((await (await hub.call(foliosPath(project), "GET", headers)).json()) as { folios: HubFolio[] }).folios;
const openLink = (folio: HubFolio) => hub.call(folio.url.slice(origin.length));

describe("access levels", () => {
  test("a new folio is private: its owner opens it, another person does not learn that it exists", async () => {
    const folio = await published(token);
    expect(folio).toMatchObject({ access: "private", mine: true, sharedOwner: false, ownerLabel: "owner@example.com", version: 1, bytes: Buffer.byteLength(page), url: `${origin}/?project=${project}&view=folios&folio=${folio.id}` });
    expect(await (await hub.call(folioPagePath(project, folio.id), "GET", owner.headers)).text()).toBe(page);
    for (const reader of [other.headers, bearer(operatorToken)]) {
      expect((await hub.call(folioPagePath(project, folio.id), "GET", reader)).status).toBe(404);
      expect((await hub.call(folioPath(project, folio.id), "GET", reader)).status).toBe(404);
      expect(await listed(reader)).toEqual([]);
    }
    expect((await hub.call(folioPath(project, folio.id), "DELETE", other.headers)).status).toBe(404);
  });

  test("an operator is told whose private folios a project holds, not what they are, and can delete them", async () => {
    const folio = await published(token);
    const answer = async (headers: Record<string, string>) => (await (await hub.call(foliosPath(project), "GET", headers)).json()) as ListFoliosResponse;
    expect(await answer(bearer(operatorToken))).toEqual({ folios: [], hidden: [{ id: folio.id, ownerLabel: "owner@example.com", bytes: folio.bytes, updatedAt: folio.updatedAt }] });
    expect(await answer(other.headers)).toEqual({ folios: [] });
    expect((await hub.call(folioPath(project, folio.id), "DELETE", bearer(operatorToken))).status).toBe(200);
    expect(await listed(token)).toEqual([]);
    expect((await hub.call(folioPath(project, folio.id), "DELETE", bearer(operatorToken))).status).toBe(404);
  });

  test("hub access opens it to signed-in people of the project and to nobody else", async () => {
    const folio = await setAccess(await published(token), "hub");
    expect((await listed(other.headers)).map(({ id, mine }) => [id, mine])).toEqual([[folio.id, false]]);
    expect((await hub.call(folioPagePath(project, folio.id), "GET", other.headers)).status).toBe(200);
    expect((await hub.call(folioPagePath(project, folio.id))).status).toBe(401);
    const elsewhere = bearer((await hub.createValue(other, { name: "narrow", projectIds: ["another"] })).value);
    expect((await hub.call(folioPagePath(project, folio.id), "GET", elsewhere)).status).toBe(403);
  });

  test("link access opens it without a sign-in, until it is taken back; a new link differs from the old one", async () => {
    const first = await setAccess(await published(token), "link");
    expect(first.url).toMatch(/^https:\/\/hub\.example\/f\/[\w-]{43}$/);
    expect(await (await openLink(first)).text()).toBe(page);
    expect((await setAccess(first, "link")).url).toBe(first.url);

    await setAccess(first, "private");
    const gone = await openLink(first);
    expect(gone.status).toBe(404);
    expect(await gone.text()).toContain("not available");

    const second = await setAccess(first, "link");
    expect(second.url).not.toBe(first.url);
    expect((await openLink(first)).status).toBe(404);
    expect((await openLink(second)).status).toBe(200);
    expect((await hub.call(folioPath(project, first.id), "DELETE", token)).status).toBe(200);
    expect((await openLink(second)).status).toBe(404);
  });

  test("only the owner changes who can open it; an operator may take down one that others see", async () => {
    const folio = await setAccess(await published(token), "link");
    const boss = await hub.signIn({ sub: "human-3", email: "boss@example.com" });
    for (const headers of [other.headers, boss.headers]) expect(await errorCode(await hub.call(folioAccessPath(project, folio.id), "POST", headers, { access: "private" }))).toBe("not-owner");
    expect(await errorCode(await hub.call(folioPath(project, folio.id), "DELETE", other.headers))).toBe("not-owner");
    expect((await hub.call(folioPath(project, folio.id), "DELETE", boss.headers)).status).toBe(200);
    expect((await openLink(folio)).status).toBe(404);
  });
});

test("publishing the same name again replaces the page and keeps the link; another person's folio of that name is separate", async () => {
  const folio = await published(token, { access: "link" });
  // New content under an open link is open to anyone at once: not without saying so, and nothing changes until then.
  const unsaid = await publish(token, { title: "Plan 2", html: "<p>2" });
  expect(unsaid.status).toBe(428);
  expect(await errorCode(unsaid)).toBe("folio-link-unconfirmed");
  expect(await (await openLink(folio)).text()).toBe(page);
  const again = await publish(token, { title: "Plan 2", html: "<p>2", linkConfirmed: true });
  expect(again.status).toBe(200);
  expect(((await again.json()) as PublishFolioResponse)).toMatchObject({ created: false, folio: { id: folio.id, url: folio.url, access: "link", title: "Plan 2", version: 2 } });
  expect(await (await openLink(folio)).text()).toBe("<p>2");
  expect((await published(other.headers)).id).not.toBe(folio.id);
});

test("the page runs in an origin of its own and loads and sends nothing", async () => {
  const folio = await published(token, { access: "link" });
  for (const [response, framedBy] of [[await openLink(folio), "'none'"], [await hub.call(folioPagePath(project, folio.id), "GET", owner.headers), "'self'"]] as const) {
    const policy = response.headers.get("content-security-policy")!.split("; ");
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("sandbox allow-scripts");
    expect(policy).toContain(`frame-ancestors ${framedBy}`);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("x-robots-tag")).toContain("noindex");
    expect(response.headers.get("set-cookie")).toBeNull();
  }
});

test("the page is the same one Keryx Desktop shows: one policy", async () => {
  const desktop = await Bun.file(join(import.meta.dir, "../../../apps/desktop/src-tauri/src/folio.rs")).text();
  const policy = /pub const POLICY: &str = "([^"]+)"/.exec(desktop)![1]!;
  const folio = await published(token, { access: "link" });
  expect((await openLink(folio)).headers.get("content-security-policy")).toBe(`${policy}; frame-ancestors 'none'`);
});

test("an agent credential publishes and reads nothing, and a cookie request from another site is refused", async () => {
  const folio = await published(token, { access: "hub" });
  expect(await errorCode(await publish(bearer(agentToken)))).toBe("human-required");
  expect(await errorCode(await hub.call(folioPagePath(project, folio.id), "GET", bearer(agentToken)))).toBe("human-required");
  expect(await errorCode(await publish({ ...owner.headers, Origin: "https://evil.example" }))).toBe("origin-denied");
});

test("refuses what is not a folio, and more than one owner may hold", async () => {
  for (const body of [{ html: " " }, { html: 1 }, { name: "" }, { name: "a\nb" }, { title: "x".repeat(121) }, { access: "public" }, { linkConfirmed: false }, { extra: 1 }]) expect((await publish(token, body)).status).toBe(400);
  expect((await publish(token, { html: "x".repeat(FOLIO_MAX_BYTES + 1) })).status).toBe(413);
  expect((await publish(token, { html: "\"".repeat(FOLIO_MAX_BYTES) })).status).toBe(201);
  for (let i = 1; i < OWNER_FOLIOS_MAX; i++) expect((await publish(token, { name: `${i}.html`, html: "x" })).status).toBe(201);
  expect(await errorCode(await publish(token, { name: "one-more.html" }))).toBe("folio-limit-reached");
  expect((await publish(token, { html: "<p>replacing still works" })).status).toBe(200);
});

test("a project that holds a folio is not deleted", async () => {
  await published(token);
  const answer = (await (await hub.call(`/hub/v1/projects/${project}/deletion`, "GET", bearer(operatorToken))).json()) as { blockers: string[] };
  expect(answer.blockers).toContain("retained-history");
});

test("on a Hub without personal sign-in the shared token is the owner, and the answer says so", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hub-folios-shared-"));
  const shared = randomBytes(32).toString("hex");
  const app = createHubApplication({ dataDir: dir, operatorToken: shared, agentToken: randomBytes(32).toString("hex") });
  const post = (path: string, body: unknown) => app.fetch(new Request(`http://127.0.0.1:8787${path}`, { method: "POST", headers: { ...bearer(shared), "Content-Type": "application/json", "Idempotency-Key": "k" }, body: JSON.stringify(body) }));
  try {
    const made = (await (await post("/hub/v1/projects", { name: "P" })).json()) as { id?: string; project?: { id: string } };
    const { folio } = (await (await post(foliosPath(made.id ?? made.project!.id), { name: "a.html", title: "A", html: page, access: "link" })).json()) as PublishFolioResponse;
    expect(folio).toMatchObject({ sharedOwner: true, mine: true });
    expect(folio.url).toStartWith("http://127.0.0.1:8787/f/");
  } finally { app.close(); rmSync(dir, { recursive: true, force: true }); }
});
