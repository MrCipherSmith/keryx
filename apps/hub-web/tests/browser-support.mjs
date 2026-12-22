/**
 * Helpers for the real-browser scripts of this package: the browser library, the deterministic two-process serve
 * fixture (src/lib/hub-machine/trial.test-support.ts), a private operator sign-in, Hub record polling and the layout
 * probes. Nothing here prints a token, a cookie or an Authorization header, and none goes into what a script writes as
 * evidence. The session cookie of a sign-in lives in the browser context it was made for and nowhere else.
 */
import { Buffer } from "node:buffer";
import { spawn, spawnSync } from "node:child_process";
import { X509Certificate, createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";

export const root = path.resolve(import.meta.dirname, "../../..");
export const viewports = { 320: { width: 320, height: 568 }, 375: { width: 375, height: 812 }, desktop: { width: 1366, height: 900 } };
/** The reply of the fixture's deterministic provider once a turn's tool has run. */
export const TRIAL_REPLY = "Deterministic native trial completed. No vendor model was called.";
/** The fixture's provider reads the ordinal from this prefix and picks the tool from the words after it. */
export const trialTurn = (ordinal, text) => `keryx-trial-turn-${ordinal}: ${text}`;
/** The command line of a supervised child carries the fixture's process id, the machine and the turn ordinal. */
export const supervisedMarker = (fixturePid, machine, ordinal) => `keryx-trial-supervised-${fixturePid}-${machine}-${ordinal}`;

const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
const bun = process.versions.bun ? process.execPath : "bun";

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** `--name=value` arguments as a map; a bare `--name` maps to an empty string. */
export function parseOptions(argv) {
  return new Map(argv.map((arg) => {
    const at = arg.indexOf("=");
    return at < 0 ? [arg, ""] : [arg.slice(0, at), arg.slice(at + 1)];
  }));
}

/** The browser library of this machine; nothing is installed. KERYX_PLAYWRIGHT_CHANNEL selects an installed browser. */
export function loadBrowserLibrary() {
  const modulePath = process.env.KERYX_PLAYWRIGHT_MODULE || "/opt/homebrew/lib/node_modules/@playwright/mcp/node_modules/playwright";
  const channel = process.env.KERYX_PLAYWRIGHT_CHANNEL || undefined;
  const { chromium } = createRequire(import.meta.url)(modulePath);
  return { chromium, modulePath, channel, launchOptions: { headless: true, ...(channel ? { channel } : {}) } };
}

/** Polls `read` until `done` accepts its value; the timeout error names the condition and the last value seen. */
export async function until(read, done, ms = 20000, label = "condition") {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await read();
    if (done(value)) return value;
    if (Date.now() > deadline) throw new Error(`timeout: ${label}: ${JSON.stringify(value)?.slice(0, 300)}`);
    await sleep(150);
  }
}

const processTable = (columns) => spawnSync("ps", ["-axo", columns]).stdout.toString().split("\n");
export const processesWith = (text) => processTable("pid=,command=").filter((line) => line.includes(text));
function killGroups(text) {
  for (const line of processTable("pgid=,command=").filter((entry) => entry.includes(text))) {
    try {
      process.kill(-Number(line.trim().split(/\s+/)[0]), "SIGKILL");
    } catch {
      /* The group is already gone. */
    }
  }
}

/**
 * Starts the fixture as its own process and resolves with what it printed when ready, its pid and a `stop`.
 * A fixture that is not ready in time is ended before the rejection, so a failed start leaves no process behind.
 * `command` and `readyMs` exist for the check of that path; a script calls it without arguments. `readyKind` is the
 * `kind` of the JSON line the process prints when it is ready.
 */
export async function startFixture({ command = [bun, "--no-env-file", "--config=/dev/null", path.join(root, "src/lib/hub-machine/trial.test-support.ts")], readyMs = 90000, readyKind = "trial-ready" } = {}) {
  const child = spawn(command[0], command.slice(1), { cwd: root, stdio: ["ignore", "pipe", "pipe"], env: gitEnv });
  let buffer = "";
  // The end of what the fixture wrote to stderr: the reason of a start that failed.
  let complaint = "";
  child.stderr.on("data", (chunk) => { complaint = (complaint + chunk.toString()).slice(-600); });
  const ready = await new Promise((resolve, reject) => {
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      // The fixture removes its own processes and files on SIGTERM; SIGKILL is for one that does not answer.
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 10000).unref();
    }, readyMs);
    child.stdout.on("data", (chunk) => {
      // A ready line after the timer fired is ignored: the fixture is being ended, and the exit handler rejects.
      if (late) return;
      buffer += chunk.toString();
      // Only the unfinished last line is kept; every complete line is looked at once.
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (!line.startsWith("{")) continue;
        try {
          const value = JSON.parse(line);
          if (value.kind === readyKind) {
            clearTimeout(timer);
            resolve(value);
            return;
          }
        } catch {
          /* Not a JSON line of the fixture. */
        }
      }
    });
    // A spawn that fails (no such command) emits `error` and no `exit`.
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(new Error(`fixture did not start: ${error.message}`));
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(late ? `fixture-not-ready after ${readyMs / 1000} s; its process was ended` : `fixture exited with code ${code} before it was ready${complaint ? `: ${complaint.trim()}` : ""}`));
    });
  });
  const exited = new Promise((resolve) => child.on("exit", resolve));
  return {
    ...ready,
    pid: child.pid,
    async stop() {
      const failures = await releaseEach([
        ["supervised children", () => { for (const target of ready.targets ?? []) killGroups(supervisedMarker(child.pid, target.machine, "")); }],
        ["fixture process", async () => {
          child.kill("SIGTERM");
          const forced = setTimeout(() => child.kill("SIGKILL"), 30000);
          await exited;
          clearTimeout(forced);
        }],
        ["fixture files", () => rmSync(ready.root, { recursive: true, force: true })],
      ]);
      if (failures.length) throw new Error(failures.join("; "));
    },
  };
}

/**
 * Runs every release in order, each on its own: one that throws does not keep the next from running.
 * Resolves with one line per failure, empty when everything was released.
 */
export async function releaseEach(releases) {
  const failures = [];
  for (const [what, release] of releases) {
    try {
      await release();
    } catch (error) {
      failures.push(`${what} was not released: ${String(error instanceof Error ? error.message : error).slice(0, 300)}`);
    }
  }
  return failures;
}

/** Signs the browser context in as the fixture's operator through the login endpoint; the token never leaves this call. */
export async function signIn(context, fixture) {
  const token = readFileSync(fixture.credentialsFile, "utf8");
  const response = await context.request.post(fixture.origin + "/hub/v1/session", { data: { token }, headers: { Origin: fixture.origin, "Idempotency-Key": randomUUID() } });
  if (!response.ok()) throw new Error(`fixture sign-in refused with status ${response.status()}`);
}

/** Hub records over the signed-in context: `read(route)` and `write(route, body)` return parsed JSON or throw with the status. */
export function hubRecords(context, origin) {
  return {
    async read(route) {
      const response = await context.request.get(origin + route);
      if (!response.ok()) throw new Error(`Hub GET ${route} answered ${response.status()}`);
      return response.json();
    },
    async write(route, body) {
      const response = await context.request.post(origin + route, { data: body, headers: { Origin: origin, "Idempotency-Key": randomUUID() } });
      if (!response.ok()) throw new Error(`Hub POST ${route} answered ${response.status()}`);
      return response.json();
    },
  };
}

/** The message catalogs of one language, so a script finds controls by the words the application shows. */
export async function dictionaries(lang) {
  const load = async (name) => (await import(path.join(root, `apps/hub-web/src/i18n/${name}.${lang}.ts`))).default;
  const [remote, common, library, push] = await Promise.all([load("remote"), load("common"), load("library"), load("push")]);
  return { remote, common, library, push };
}

/** The Web Push wire contract of the Hub: its paths, message types and the target of a click. */
export const pushContract = () => import(path.join(root, "src/hub/push/contract.ts"));

/** A catalog sentence with its `{{name}}` places filled, as the application shows it. */
export const phrase = (template, values) => template.replace(/\{\{(\w+)\}\}/g, (_, name) => String(values[name]));

/**
 * The layout of the current screen: the document width against the viewport, every button, link, field, label and
 * heading that leaves the viewport sideways without a horizontally scrollable ancestor, and every button whose text
 * is clipped.
 */
export function layoutProbe(page) {
  return page.evaluate(() => {
    const width = window.innerWidth;
    const scrollable = (element) => {
      for (let node = element.parentElement; node; node = node.parentElement) {
        if (["auto", "scroll"].includes(window.getComputedStyle(node).overflowX) && node.scrollWidth > node.clientWidth) return true;
      }
      return false;
    };
    const name = (element) => `${element.tagName.toLowerCase()} ${(element.getAttribute("aria-label") || element.textContent || "").trim().slice(0, 40)}`;
    const shown = (element) => {
      const box = element.getBoundingClientRect();
      const style = window.getComputedStyle(element);
      return box.width > 1 && box.height > 1 && style.visibility !== "hidden";
    };
    const outside = [...document.querySelectorAll("button,a,input,select,textarea,label,summary,h1,h2,h3,h4,h5,h6,[role=button],[role=tab]")]
      .filter((element) => {
        if (!shown(element)) return false;
        const box = element.getBoundingClientRect();
        return (box.right > width + 1 || box.left < -1) && !scrollable(element);
      })
      .map(name);
    const clipped = [...document.querySelectorAll("button,[role=button],[role=tab]")]
      .filter((element) => shown(element) && element.scrollWidth > element.clientWidth + 1)
      .map(name);
    return { documentWidth: document.documentElement.scrollWidth, viewport: width, outside: outside.slice(0, 8), clipped: clipped.slice(0, 8) };
  });
}

/** The box of the control a pointer would hit, in CSS pixels, after it has been scrolled into view. */
export async function targetBox(locator) {
  await locator.scrollIntoViewIfNeeded();
  const box = await locator.boundingBox();
  if (!box) throw new Error("the control has no box: it is not rendered");
  return { width: Math.round(box.width * 100) / 100, height: Math.round(box.height * 100) / 100 };
}

/**
 * The touch size, in CSS pixels, that the global stylesheet gives `.hub-button` under its phone-or-coarse-pointer
 * condition. Read from the stylesheet so a script measures against the value the application sets, not a copy of it.
 */
export function touchSizeOfStylesheet() {
  const css = readFileSync(path.join(root, "apps/hub-web/src/styles.css"), "utf8");
  const rule = /@media \(max-width: 767px\), \(pointer: coarse\) \{[^@]*?\.hub-button[^{]*\{([^}]*)\}/.exec(css);
  const sizes = rule && ["min-width", "min-height"].map((property) => new RegExp(`${property}:\\s*(\\d+)px`).exec(rule[1])?.[1]);
  if (!sizes || !sizes[0] || sizes[0] !== sizes[1]) throw new Error("styles.css sets no single touch size for .hub-button under (max-width: 767px), (pointer: coarse)");
  return Number(sizes[0]);
}

/** Every rendered button, link, form control and fold summary inside `region`, with its box in CSS pixels. */
export function controlSizes(page, region) {
  return page.evaluate((selector) => {
    const round = (value) => Math.round(value * 100) / 100;
    return [...document.querySelectorAll(selector)]
      .flatMap((area) => [...area.querySelectorAll("button,a[href],input,select,textarea,summary,[role=button],[role=link]")])
      .filter((element) => element.getClientRects().length > 0 && window.getComputedStyle(element).visibility !== "hidden")
      .map((element) => {
        const box = element.getBoundingClientRect();
        return { control: `${element.tagName.toLowerCase()} ${(element.getAttribute("aria-label") || element.textContent || "").trim().slice(0, 40)}`, width: round(box.width), height: round(box.height) };
      });
  }, region);
}

// The session-library fixture: a Hub process with per-person sign-in, synced sessions of two people, and an edge in
// front of it. The Hub accepts per-person sign-in only behind an HTTPS public origin and only with an assertion signed
// by its identity provider, so the fixture process holds a signing key, answers the Hub's key request from it instead
// of from the provider's network address, and runs a TLS edge that adds the owner's assertion to every request, as
// the access edge of a deployment does. No key, assertion, cookie or token leaves that process.

/** The origin the browser opens; `libraryBrowserArgs` points it at the fixture's edge on loopback. */
export const LIBRARY_ORIGIN = "https://hub.example";
/** Lines of the long session: more than two archive pages of the page. */
export const LIBRARY_ARCHIVE_LINES = 450;
/** Stored texts a script looks for in the transcript of the long session. */
export const LIBRARY_TEXT = {
  first: "Find where the transcript layout of the session library is defined.",
  unbroken: `transcript_layout_${"0123456789abcdef".repeat(40)}`,
  toolName: "read_file",
  toolArguments: JSON.stringify({ path: `apps/hub-web/src/features/${"session-library-".repeat(20)}layout.css` }),
  toolOutput: `/* ${"minified-rule;".repeat(60)} */`,
  withheld: "First lines of an output whose rest stayed on the machine.",
  compaction: "Earlier turns were summarised: the layout work started in the session library.",
  last: `Last line of the archive, number ${LIBRARY_ARCHIVE_LINES}.`,
};
const LIBRARY_FIXTURE_FLAG = "--session-library-fixture";
const LIBRARY_READY = "library-ready";
const LIBRARY_PEOPLE = { owner: "owner@example.com", member: "member@example.com" };
// The Hub accepts only an issuer of this form; nothing is ever sent to it.
const LIBRARY_ISSUER = "https://team.cloudflareaccess.com";
const LIBRARY_AUDIENCE = "session-library-fixture";

/** Starts the session-library fixture as its own process; resolves as `startFixture` does. */
export function startLibraryFixture() {
  return startFixture({ command: [bun, "--no-env-file", "--config=/dev/null", import.meta.filename, LIBRARY_FIXTURE_FLAG], readyKind: LIBRARY_READY });
}

/** Browser arguments that put the fixture's origin on its loopback edge and accept that edge's certificate and no other. */
export function libraryBrowserArgs(fixture) {
  return [`--host-resolver-rules=MAP ${new URL(fixture.origin).hostname}:443 127.0.0.1:${fixture.edgePort}`, `--ignore-certificate-errors-spki-list=${fixture.certificateKeyDigest}`];
}

/** The lines of the long session: every shape the transcript shows, then plain turns up to LIBRARY_ARCHIVE_LINES. */
function longArchive() {
  const at = (minute) => new Date(Date.UTC(2026, 11, 6, 10, minute)).toISOString();
  const shapes = [
    { role: "user", content: LIBRARY_TEXT.first, ts: at(0) },
    { role: "assistant", content: "", toolCalls: [{ id: "call-1", name: LIBRARY_TEXT.toolName, arguments: LIBRARY_TEXT.toolArguments }], ts: at(1) },
    { role: "tool", toolCallId: "call-1", content: LIBRARY_TEXT.toolOutput, ts: at(2) },
    { role: "tool", toolCallId: "call-2", content: LIBRARY_TEXT.withheld, outputWithheld: true, ts: at(3) },
    { role: "assistant", content: `The layout is in one stylesheet, ${LIBRARY_TEXT.unbroken}.\n\n\`\`\`css\n.session-library-transcript .session-message-content, .session-library-transcript .markdown { min-width: 0; overflow-wrap: anywhere; }\n\`\`\`\n`, ts: at(4) },
    { role: "user", content: `Check ${LIBRARY_TEXT.unbroken.toUpperCase()} as well.`, ts: at(5) },
    { role: "system", kind: "compaction", content: LIBRARY_TEXT.compaction, ts: at(6) },
    { type: "fixture-note", payload: { reason: "a line of a shape the page does not know", detail: "x".repeat(300) } },
  ];
  const plain = Array.from({ length: LIBRARY_ARCHIVE_LINES - shapes.length - 1 }, (_, index) => ({
    role: index % 2 === 0 ? "user" : "assistant",
    content: `Plain turn ${shapes.length + index + 1} of the long archive.`,
    ts: at(7 + index),
  }));
  return [...shapes, ...plain, { role: "assistant", content: LIBRARY_TEXT.last, ts: at(7 + plain.length) }];
}

/** A certificate for `host` that only this fixture holds, and the digest of its public key for the browser. */
function edgeCertificate(directory, host) {
  const keyFile = path.join(directory, "edge-key.pem");
  const certFile = path.join(directory, "edge-cert.pem");
  const made = spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", keyFile, "-out", certFile, "-days", "2", "-subj", `/CN=${host}`, "-addext", `subjectAltName=DNS:${host}`], { stdio: ["ignore", "ignore", "pipe"], timeout: 30000 });
  if (made.status !== 0) throw new Error(`openssl made no certificate for the fixture edge (status ${made.status}): ${String(made.error ?? made.stderr).slice(-300)}`);
  const cert = readFileSync(certFile, "utf8");
  const keyDigest = createHash("sha256").update(new X509Certificate(cert).publicKey.export({ type: "spki", format: "der" })).digest("base64");
  return { cert, key: readFileSync(keyFile, "utf8"), keyDigest };
}

/** The fixture process: runs until SIGTERM or SIGINT, then stops the edge and the Hub and removes its files. */
async function runLibraryFixture() {
  const { startHub } = await import(path.join(root, "src/hub/server.ts"));
  const sync = await import(path.join(root, "src/hub/session-sync/contract.ts"));
  // A variable specifier: only Bun resolves this module, and the Vitest case of this file must still load it.
  const bunModule = "bun";
  const { serve } = await import(/* @vite-ignore */ bunModule);
  const directory = mkdtempSync(path.join(realpathSync(tmpdir()), "keryx-library-fixture-"));
  let hub;
  let edge;
  const release = async () => {
    try {
      await edge?.stop(true);
      await hub?.stop(true);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  };
  // Registered as soon as there is something to remove, so a start that is ended early (SIGINT/SIGTERM before the
  // fixture is ready) still stops what exists by then and removes its files. `release` tolerates a Hub and an edge
  // that are not created yet.
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    void release().then(() => process.exit(0), () => process.exit(1));
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    const signing = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const assertion = (subject, email) => {
      const claims = { iss: LIBRARY_ISSUER, aud: [LIBRARY_AUDIENCE], sub: subject, email, exp: Math.floor(Date.now() / 1000) + 7200 };
      const unsigned = [{ alg: "RS256", kid: "key" }, claims].map((part) => Buffer.from(JSON.stringify(part)).toString("base64url")).join(".");
      return `${unsigned}.${sign("RSA-SHA256", Buffer.from(unsigned), signing.privateKey).toString("base64url")}`;
    };
    const rolesFile = path.join(directory, "roles.json");
    writeFileSync(rolesFile, JSON.stringify(Object.values(LIBRARY_PEOPLE).map((email) => ({ email, role: "operator" }))));
    hub = startHub({
      host: "127.0.0.1",
      port: 0,
      dataDir: path.join(directory, "hub"),
      operatorToken: `library-operator-${randomBytes(32).toString("base64url")}`,
      agentToken: `library-agent-${randomBytes(32).toString("base64url")}`,
      publicOrigin: LIBRARY_ORIGIN,
      cloudflareAccess: { issuer: LIBRARY_ISSUER, audience: LIBRARY_AUDIENCE, rolesFile },
      accessDependencies: { fetch: async () => Response.json({ keys: [{ ...signing.publicKey.export({ format: "jwk" }), kid: "key", alg: "RS256" }] }) },
    });
    const hubOrigin = hub.url.origin;
    const call = async (route, { method = "GET", headers = {}, body } = {}) => {
      const response = await fetch(hubOrigin + route, {
        method,
        headers: { ...headers, ...(method === "GET" ? {} : { "Idempotency-Key": randomUUID() }), ...(body === undefined ? {} : { "Content-Type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(10000),
      });
      if (!response.ok) throw new Error(`library fixture: ${method} ${route} answered ${response.status}`);
      return response;
    };
    /** One person: the assertion their edge would add, their browser sign-in, and a personal token to sync with. */
    const person = async (subject, email) => {
      const jwt = assertion(subject, email);
      const edgeHeaders = { Origin: LIBRARY_ORIGIN, "Cf-Access-Jwt-Assertion": jwt };
      const signedIn = await call("/hub/v1/session/cloudflare", { method: "POST", headers: edgeHeaders, body: {} });
      const cookie = (signedIn.headers.get("set-cookie") ?? "").split(";")[0];
      if (!cookie) throw new Error("library fixture: the per-person sign-in set no session cookie");
      const created = await (await call(sync.personalTokensPath(), { method: "POST", headers: { ...edgeHeaders, Cookie: cookie }, body: { name: "library fixture" } })).json();
      return { jwt, browser: { ...edgeHeaders, Cookie: cookie }, bearer: { Authorization: `Bearer ${created.value}` } };
    };
    const [owner, member] = await Promise.all([person("library-owner", LIBRARY_PEOPLE.owner), person("library-member", LIBRARY_PEOPLE.member)]);
    const projectName = "Session library fixture";
    const project = await (await call("/hub/v1/projects", { method: "POST", headers: owner.browser, body: { name: projectName } })).json();

    /** Seeds one session through the sync routes as a shell does: create, then one append of all its lines. */
    const seed = async (who, ownedBy, title, visibility, lines) => {
      const installationId = `installation-${ownedBy}`;
      const meta = {
        title,
        provider: "fixture",
        model: "fixture-model",
        createdAt: "2026-12-06T10:00:00.000Z",
        updatedAt: "2026-12-06T18:00:00.000Z",
        messageCounts: { user: lines.filter((line) => line.role === "user").length, assistant: lines.filter((line) => line.role === "assistant").length },
        compactionCount: lines.filter((line) => line.kind === "compaction").length,
        git: { remote: "https://git.example/team/keryx.git", branch: "feature/session-library-browser-run", head: "c".repeat(40), dirty: false },
      };
      const created = await (await call(sync.syncedSessionsPath(project.id), { method: "POST", headers: who.bearer, body: { installationId, localSessionId: randomUUID(), machineLabel: `${ownedBy} laptop`, projectPath: "/work/keryx", meta, visibility } })).json();
      const append = { operationId: randomUUID(), installationId, expectedGeneration: 0, expectedNextSeq: 0, expectedPrefixDigest: sync.EMPTY_ARCHIVE_DIGEST, lines, resultPrefixDigest: lines.reduce((digest, line) => sync.extendPrefixDigest(digest, line), sync.EMPTY_ARCHIVE_DIGEST) };
      await call(sync.syncedSessionAppendPath(project.id, created.session.id), { method: "POST", headers: who.bearer, body: append });
      return { id: created.session.id, title, visibility, ownedBy, lines: lines.length };
    };
    const short = (topic) => [{ role: "user", content: `A question about ${topic}.`, ts: "2026-12-06T11:00:00.000Z" }, { role: "assistant", content: `An answer about ${topic}.`, ts: "2026-12-06T11:01:00.000Z" }];
    // One after another: the Hub lists by sync time, and each session gets its own.
    const sessions = {
      long: await seed(owner, "owner", "Long private session with_an_unbroken_identifier_that_is_wider_than_a_phone_screen_0123456789", "private", longArchive()),
      shared: await seed(owner, "owner", "Session the owner shared with the project", "project", short("sharing")),
      doomed: await seed(owner, "owner", "Session the owner deletes, with_an_unbroken_identifier_that_is_wider_than_a_phone_screen_9876543210", "private", short("deleting")),
      member: await seed(member, "member", "Session another person shared", "project", short("reading another person's session")),
      memberPrivate: await seed(member, "member", "Session another person kept private", "private", short("privacy")),
    };

    const tls = edgeCertificate(directory, new URL(LIBRARY_ORIGIN).hostname);
    edge = serve({
      hostname: "127.0.0.1",
      port: 0,
      tls: { cert: tls.cert, key: tls.key },
      fetch(request) {
        const url = new URL(request.url);
        const headers = new Headers(request.headers);
        headers.delete("host");
        // What the browser sent under this name is dropped: the edge alone says who the person is.
        headers.set("Cf-Access-Jwt-Assertion", owner.jwt);
        // No timeout of its own: the application holds some requests open, and the browser's own cancel ends this one.
        return fetch(hubOrigin + url.pathname + url.search, { method: request.method, headers, body: request.body, redirect: "manual", decompress: false, signal: request.signal });
      },
    });
    console.log(JSON.stringify({ kind: LIBRARY_READY, root: directory, origin: LIBRARY_ORIGIN, edgePort: edge.port, certificateKeyDigest: tls.keyDigest, projectId: project.id, projectName, people: LIBRARY_PEOPLE, sessions }));
  } catch (error) {
    await release();
    throw error;
  }
  await new Promise(() => {});
}

if (import.meta.main && process.argv.includes(LIBRARY_FIXTURE_FLAG)) await runLibraryFixture();
