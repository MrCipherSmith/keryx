/**
 * Helpers for the real-browser scripts of this package: the browser library, the deterministic two-process serve
 * fixture (src/lib/hub-machine/trial.test-support.ts), a private operator sign-in, Hub record polling and the layout
 * probes. Nothing here prints a token, a cookie or an Authorization header, and none goes into what a script writes as
 * evidence. The session cookie of a sign-in lives in the browser context it was made for and nowhere else.
 */
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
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
 * `command` and `readyMs` exist for the check of that path; a script calls it without arguments.
 */
export async function startFixture({ command = [bun, "--no-env-file", "--config=/dev/null", path.join(root, "src/lib/hub-machine/trial.test-support.ts")], readyMs = 90000 } = {}) {
  const child = spawn(command[0], command.slice(1), { cwd: root, stdio: ["ignore", "pipe", "pipe"], env: gitEnv });
  let buffer = "";
  child.stderr.resume();
  const ready = await new Promise((resolve, reject) => {
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      // The fixture removes its own processes and files on SIGTERM; SIGKILL is for one that does not answer.
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 10000).unref();
    }, readyMs);
    child.stdout.on("data", (chunk) => {
      buffer += chunk.toString();
      for (const line of buffer.split("\n")) {
        if (!line.startsWith("{")) continue;
        try {
          const value = JSON.parse(line);
          if (value.kind === "trial-ready") {
            clearTimeout(timer);
            resolve(value);
          }
        } catch {
          /* An incomplete line; the next chunk completes it. */
        }
      }
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(late ? `fixture-not-ready after ${readyMs / 1000} s; its process was ended` : `fixture exited with code ${code} before it was ready`));
    });
  });
  const exited = new Promise((resolve) => child.on("exit", resolve));
  return {
    ...ready,
    pid: child.pid,
    async stop() {
      const failures = await releaseEach([
        ["supervised children", () => { for (const target of ready.targets) killGroups(supervisedMarker(child.pid, target.machine, "")); }],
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
  return { remote: await load("remote"), common: await load("common") };
}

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
