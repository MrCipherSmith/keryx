/**
 * Real-browser test of the installable application and of the live remote-session views at phone width, against the
 * embedded web build and the deterministic two-process serve fixture. Not a Vitest case; run it with Bun:
 *
 *   KERYX_PLAYWRIGHT_CHANNEL=chrome bun --no-env-file apps/hub-web/tests/mobile-pwa.e2e.mjs [--cells=en-375,en-320,ru-375,ru-320,en-desktop] [--out=<dir>] [--shots=<dir>]
 *
 * Cells are <language>-<size>: en or ru, and 320 (320x568, touch), 375 (375x812, touch) or desktop (1366x900); the
 * default is en-375. Each cell gets its own fixtures and browser profiles and runs the same twenty-three steps (steps
 * 11 to 17 are the session library and steps 18 to 23 the notifications page and the push handlers of the service
 * worker, both on a second Hub process with per-person sign-in); a control is
 * found by the words of the cell's language. Every step is checked against Hub records, files and processes of the
 * fixture machine, not only against the page. The script prints one JSON line per cell and exits non-zero when any
 * assertion fails.
 *
 * Step 20 asks the browser's own push service for a subscription, so it needs that service to be reachable. Where it
 * is not, and for what no script can do (a real click on a system notification, a hidden page in a headless browser),
 * the cell records the fact under `notProven` with the reason and does not fail.
 *
 * Evidence and screenshots go to --out / --shots; without --out a new temporary directory is made and its path is
 * printed. Nothing printed, and nothing in the evidence file or the screenshots, holds a token, a cookie or an
 * Authorization header. The session cookie exists only in the temporary browser profile of a cell, and that profile
 * is removed when the cell ends.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { PRESENCE_INTERVAL_MS } from "../src/features/push/presence-interval.ts";
import {
  LIBRARY_ARCHIVE_LINES,
  LIBRARY_TEXT,
  TRIAL_REPLY,
  controlSizes,
  dictionaries,
  hubRecords,
  layoutProbe,
  libraryBrowserArgs,
  loadBrowserLibrary,
  parseOptions,
  phrase,
  processesWith,
  pushContract,
  releaseEach,
  root,
  signIn,
  startFixture,
  startLibraryFixture,
  supervisedMarker,
  targetBox,
  touchSizeOfStylesheet,
  trialTurn,
  until,
  viewports,
} from "./browser-support.mjs";

const MIN_TARGET = 44;
/** The touch size the library's controls are measured against: the one the global stylesheet sets. */
const TOUCH_SIZE = touchSizeOfStylesheet();
/** Lines the library asks per archive page (ARCHIVE_PAGE_SIZE in src/features/session-library/api.ts). */
const ARCHIVE_PAGE = 200;
/** The least width at which the project name in the header still tells projects apart. */
const MIN_PROJECT_NAME = 60;
const PROFILE = "remote-restricted";
/** The fixed texts of the service worker template, by language and message type: what a notification may show. */
const WORKER_TEXTS = (() => {
  const template = readFileSync(path.join(root, "apps/hub-web/public/sw.js"), "utf8");
  const table = /^const TEXTS = (\{\n[\s\S]*?\n\});$/m.exec(template);
  if (!table) throw new Error("apps/hub-web/public/sw.js holds no TEXTS table");
  return new Function(`return (${table[1]});`)();
})();
/** The navigation toggle is labelled in the component, not in a catalog (apps/hub-web/src/app/App.tsx). */
const OPEN_NAVIGATION = { en: "Open navigation", ru: "Открыть навигацию" };
/** A document long enough to scroll its reader on every viewport of this script. */
const LONG_DOCUMENT = {
  path: "wiki/reader-layout.md",
  title: "Reader layout document",
  content: "# Reader layout document\n\n" + Array.from({ length: 60 }, (_, n) => `Paragraph ${n + 1} of a document that is long enough to scroll its reader on a phone.`).join("\n\n") + "\n",
};
/** A browser close that never settles must not keep the fixture and the profile behind it from being released. */
const CLOSE_MS = 30000;
const withinMs = (work, ms, what) => {
  let timer;
  const limit = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} took longer than ${ms / 1000} s`)), ms); });
  return Promise.race([Promise.resolve(work), limit]).finally(() => clearTimeout(timer));
};
const options = parseOptions(process.argv.slice(2));
// A directory of this run alone: a fixed name in the shared temporary directory could be another user's, or a link.
const outDir = options.get("--out") ? path.resolve(options.get("--out")) : mkdtempSync(path.join(tmpdir(), "keryx-mobile-pwa-"));
const shotsDir = path.resolve(options.get("--shots") || path.join(outDir, "shots"));
const cellIds = (options.get("--cells") || "en-375").split(",").filter(Boolean);
/** Why a cell id cannot run, or null: checked for every id before the first fixture starts. */
const cellProblem = (id) => {
  const [lang, size] = id.split("-");
  return Object.hasOwn(OPEN_NAVIGATION, lang) && viewports[size] ? null : `unknown cell ${id}: expected <en|ru>-<320|375|desktop>, for example en-375`;
};
const unknownCells = cellIds.map(cellProblem).filter(Boolean);
if (unknownCells.length) {
  console.error(unknownCells.join("\n"));
  process.exit(2);
}
const library = loadBrowserLibrary();
console.error(`evidence directory: ${outDir}`);

const STEPS = [
  [1, "Installable: no installability error, a parsed manifest, the service worker activated at scope /"],
  [2, "The session list of the project shows the session with its state"],
  [3, "The session opens and the transcript shows the operator turn and the assistant reply in order"],
  [4, "A message is sent from the composer and the turn completes"],
  [5, "A running turn is stopped from the page: the run ends cancelled and the supervised child is gone"],
  [6, "An approval is allowed once and the patch is applied exactly once"],
  [7, "An approval is denied and no file appears"],
  [8, "The data access statement opens from the header and closes"],
  [9, "Caches hold only shell paths, nothing under /hub/ and no session text of this run"],
  [10, "Offline, a reload still renders the application shell; back online the application works"],
  [11, "Session library: with a per-person sign-in the tab opens from the navigation and lists the sessions the person may see"],
  [12, "Session library: an open session shows every line shape, pages its archive with Show more and has no composer"],
  [13, "Session library: the owner shares a session through the confirmation and makes it private again, and the list follows"],
  [14, "Session library: the owner deletes a session through the confirmation and its row is gone"],
  [15, "Session library: another person's session has no visibility control and no delete"],
  [16, "Session library: no cache entry is under /hub/ and no browser store holds a session"],
  [17, "Session library: opened offline it shows the connection error with Retry, and Retry loads the list once online"],
  [18, "Notifications: the page opens from the menu without asking for the permission, and its off state fits the screen"],
  [19, "Notifications: with the permission denied the page says so and offers no Enable"],
  [20, "Notifications: Enable subscribes this browser and the Hub lists the device; another device is revoked; Disable removes this one from the Hub and the browser"],
  [21, "Notifications: a push delivered to the installed worker shows the fixed text of its type and language, with its tag and target"],
  [22, "Notifications: a click leads the page to the target, and presence is reported only while a live view is open"],
  [23, "Notifications: the caches still hold only the shell, and no cache or browser store holds anything of a subscription"],
];

class StepFailure extends Error {}

async function runCell(id) {
  const [lang, size] = id.split("-");
  const viewport = viewports[size];
  const problem = cellProblem(id);
  if (problem) throw new Error(problem);
  const narrow = size !== "desktop";
  const { remote: L, common: C, library: Lib, push: P } = await dictionaries(lang);
  const { PUSH_MESSAGE_TYPES, pushClickTarget, pushConfigPath, pushPresencePath, pushSubscriptionsPath } = await pushContract();
  const cell = { cell: id, viewport, startedAt: new Date().toISOString(), steps: [], targets: [], smallestTarget: null, measured: { library: {}, push: {} }, notProven: [], consoleErrors: [], refusals: [], notReleased: [] };
  const steps = new Map(STEPS.map(([n, title]) => [n, { step: n, title, status: "not-run", assertions: [], screenshots: [] }]));
  cell.steps = [...steps.values()];
  let current = steps.get(1);

  /** A hard assertion: its failure ends the cell, because later steps build on it. */
  const check = (name, ok, detail) => {
    current.assertions.push({ name, ok: !!ok, ...(detail === undefined ? {} : { detail }) });
    if (!ok) throw new StepFailure(`step ${current.step}: ${name}`);
  };
  /** A layout or size assertion: its failure fails the step and the cell, and the behaviour is still exercised. */
  const expect = (name, ok, detail) => {
    current.assertions.push({ name, ok: !!ok, ...(detail === undefined ? {} : { detail }) });
  };
  /** What this run could not show, with the reason: recorded, printed, and not a failure. */
  const notProven = (what, reason) => {
    cell.notProven.push({ step: current.step, what, reason });
    console.error(`[${id}] step ${current.step}: NOT PROVEN: ${what}: ${reason}`);
  };

  // Acquired inside the try, one after another: whatever was acquired when a later step throws is released below.
  let fixture;
  let profileDir;
  let context;
  let libraryFixture;
  let libraryProfileDir;
  let libraryContext;
  /** The page the helpers below act on and the failure screenshot is taken of: the first Hub's, then the library Hub's. */
  let activePage;
  cell.browser = { version: null, channel: library.channel ?? null };
  try {
    fixture = await startFixture();
    profileDir = mkdtempSync(path.join(tmpdir(), "keryx-mobile-pwa-profile-"));
    const device = { viewport, ...(narrow ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}) };
    // A persistent profile: the browser's installability check refuses a private (incognito) context outright.
    context = await library.chromium.launchPersistentContext(profileDir, { ...library.launchOptions, ...device });
    await signIn(context, fixture);
    // The interface language is the cell's precondition; the application reads it from its own preference key.
    const setLocale = (locale) => window.localStorage.setItem("keryx.hub.locale", locale);
    await context.addInitScript(setLocale, lang);
    const hub = hubRecords(context, fixture.origin);
    const [machine] = fixture.targets;
    const projectPath = `/hub/v2/projects/${fixture.projectId}`;
    const page = context.pages()[0] ?? (await context.newPage());
    const anonymous = (url) => new URL(url).pathname.replace(/[0-9a-f-]{36}|[0-9a-f]{64}/g, ":id");
    /** Every presence report a page sent, by the sign-in of its Hub: [milliseconds since the cell started, body]. */
    const presence = { shared: [], personal: [] };
    const cellStart = Date.now();
    const watch = (watched, signIn) => {
      watched.on("request", (request) => {
        if (new URL(request.url()).pathname === pushPresencePath()) presence[signIn].push({ at: Date.now() - cellStart, body: request.postData() });
      });
      watched.on("pageerror", (error) => cell.consoleErrors.push(String(error).slice(0, 200)));
      watched.on("console", (message) => {
        if (message.type() === "error") cell.consoleErrors.push(message.text().slice(0, 200));
      });
      watched.on("response", (response) => {
        if (response.status() >= 400) cell.refusals.push({ path: anonymous(response.url()), method: response.request().method(), status: response.status() });
      });
    };
    watch(page, "shared");
    activePage = page;

    /** Every pointer and keyboard action goes through here: the control is measured before it is used. */
    const measured = async (locator, label) => {
      await locator.waitFor({ state: "visible", timeout: 20000 });
      const box = await targetBox(locator);
      const target = { label, step: current.step, ...box };
      cell.targets.push(target);
      if (!cell.smallestTarget || Math.min(box.width, box.height) < Math.min(cell.smallestTarget.width, cell.smallestTarget.height)) cell.smallestTarget = target;
      if (narrow) expect(`touch target "${label}" is at least ${MIN_TARGET} by ${MIN_TARGET} CSS pixels`, box.width >= MIN_TARGET && box.height >= MIN_TARGET, box);
    };
    const ui = {
      async click(locator, label) {
        await measured(locator, label);
        await locator.click();
      },
      async fill(locator, label, text) {
        await measured(locator, label);
        await locator.fill(text);
      },
    };
    /** `fullPage: false` is for a page too tall for one picture (a long transcript): only what the screen shows is saved. */
    const screen = async (name, { fullPage = true } = {}) => {
      const layout = await layoutProbe(activePage);
      expect(`${name}: the document does not scroll sideways`, layout.documentWidth <= viewport.width, { documentWidth: layout.documentWidth, viewport: viewport.width, innerWidth: layout.viewport });
      expect(`${name}: no control, label or heading leaves the viewport`, layout.outside.length === 0, layout.outside);
      expect(`${name}: no button text is clipped`, layout.clipped.length === 0, layout.clipped);
      mkdirSync(shotsDir, { recursive: true });
      const file = path.join(shotsDir, `${id}-step${String(current.step).padStart(2, "0")}-${name}.png`);
      if (fullPage) {
        await activePage.screenshot({ path: file, fullPage: true });
        current.screenshots.push(file);
      }
      // The full page shows every control; the second picture is what the screen shows at this moment.
      const seen = file.replace(/\.png$/, "-screen.png");
      await activePage.screenshot({ path: seen });
      current.screenshots.push(seen);
    };
    const begin = (n) => {
      if (current.status === "running") current.status = current.assertions.every((a) => a.ok) ? "passed" : "failed";
      current = steps.get(n);
      current.status = "running";
      console.error(`[${id}] step ${n}: ${current.title}`);
    };

    // Hub records and machine effects.
    const sessionTitle = `Phone session ${id}`;
    let sessionId = "";
    const sessionRecord = () => hub.read(`${projectPath}/sessions/${sessionId}`);
    const sessionRuns = async () => (await hub.read(`${projectPath}/runs`)).runs.filter((run) => run.sessionId === sessionId);
    const runRecord = (runId) => hub.read(`${projectPath}/runs/${runId}`);
    const runReaches = (runId, done, label, ms = 40000) => until(() => runRecord(runId), done, ms, `run ${label}`);
    const TERMINAL = ["succeeded", "failed", "cancelled", "rejected", "lost"];
    const hookCount = (tool) => {
      const log = path.join(machine.cwd, ".metaproject", "trial-hook-events.jsonl");
      return existsSync(log) ? readFileSync(log, "utf8").split("\n").filter((line) => line.includes(`"keryxToolName":"${tool}"`)).length : 0;
    };
    /** Every file of the checkout with its content, apart from version control and tool state. */
    const checkoutFiles = () => readdirSync(machine.cwd, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => path.relative(machine.cwd, path.join(entry.parentPath, entry.name)))
      .filter((file) => !/^\.(git|metaproject)(\/|$)/.test(file))
      .sort()
      .map((file) => file + "\n" + readFileSync(path.join(machine.cwd, file), "utf8"));
    const turns = [];

    // Page controls of the current views.
    const sidebar = page.locator("#hub-sidebar");
    const openMenu = async () => {
      const toggle = activePage.getByRole("button", { name: OPEN_NAVIGATION[lang], exact: true });
      if (narrow && (await toggle.getAttribute("aria-expanded")) !== "true") await ui.click(toggle, OPEN_NAVIGATION[lang]);
    };
    const goTo = async (label) => {
      await openMenu();
      await ui.click(activePage.locator("#hub-sidebar").getByRole("navigation", { name: C.appName }).getByRole("button", { name: label, exact: true }), `navigation: ${label}`);
    };
    const sessionCard = page.locator("section.hub-panel").filter({ has: page.getByRole("heading", { name: sessionTitle, exact: true }) });
    const workbench = page.locator(".session-workbench");
    const composer = page.locator(".session-composer");
    const editor = composer.locator("textarea").first();
    const sendButton = composer.getByRole("button", { name: L.send, exact: true });
    const stopButton = composer.getByRole("button", { name: L.chatStop, exact: true });
    const approvalDock = page.locator(".chat-approval-slot");
    const thread = page.locator(".session-thread");

    const openSessionFromList = async () => {
      await sessionCard.waitFor({ timeout: 20000 });
      await ui.click(sessionCard.getByRole("button", { name: L.chatOpen, exact: true }), L.chatOpen);
      await workbench.getByRole("heading", { level: 1, name: sessionTitle, exact: true }).waitFor({ timeout: 20000 });
    };
    /** Types a turn and sends it; resolves with the Hub run it started. */
    const send = async (words) => {
      const text = trialTurn(turns.length + 1, words);
      turns.push(text);
      await until(sessionRecord, (record) => record.state === "idle" && record.activeRunId === null, 40000, "session idle before the next turn");
      const before = new Set((await sessionRuns()).map((run) => run.runId));
      await ui.fill(editor, "message field", text);
      const consent = composer.locator("label").filter({ hasText: L.chatConsent });
      if (!(await consent.locator("input").isChecked())) await ui.click(consent, "consent to work without a Flow");
      check("the consent for work without a Flow is given", await consent.locator("input").isChecked());
      // The page offers this when its draft was typed against an older session version.
      const rebase = composer.getByRole("button", { name: L.rebase, exact: true });
      await until(async () => (await sendButton.isEnabled()) || (await rebase.isVisible()), Boolean, 20000, "send available");
      if (await rebase.isVisible()) await ui.click(rebase, L.rebase);
      await until(() => sendButton.isEnabled(), Boolean, 20000, "send enabled");
      await ui.click(sendButton, L.send);
      const started = await until(async () => (await sessionRuns()).filter((run) => !before.has(run.runId)), (list) => list.length > 0, 30000, "Hub admitted a run for the message");
      check("Hub admitted exactly one run for the message", started.length === 1, started.map((run) => run.state));
      return { text, runId: started[0].runId };
    };
    const waitingApproval = async (runId) => {
      await runReaches(runId, (run) => run.state === "waiting-approval", "waiting for approval");
      const card = approvalDock.locator("[data-chat-approval=waiting]");
      await card.waitFor({ timeout: 20000 });
      return card;
    };

    // Step 1: installability and the service worker.
    begin(1);
    await page.goto(fixture.origin + "/");
    await sidebar.waitFor({ state: "attached", timeout: 30000 });
    const registered = await until(
      () => page.evaluate(async () => (await window.navigator.serviceWorker.getRegistrations()).map((registration) => ({ scope: registration.scope, state: registration.active?.state ?? "not active", script: (registration.active ?? registration.installing ?? registration.waiting)?.scriptURL }))),
      (registrations) => registrations.length === 1 && registrations[0].state === "activated",
      30000,
      "the service worker is activated",
    );
    const worker = registered[0];
    check("the service worker is registered at scope /", worker.scope === fixture.origin + "/" && worker.script === fixture.origin + "/sw.js", { scope: new URL(worker.scope).pathname, script: new URL(worker.script).pathname });
    check("the service worker reached the activated state", worker.state === "activated", worker.state);
    await until(() => page.evaluate(() => window.navigator.serviceWorker.controller !== null), Boolean, 15000, "the worker claimed the page");
    const cdp = await context.newCDPSession(page);
    cell.browser.version = (await cdp.send("Browser.getVersion")).product;
    const manifest = await cdp.send("Page.getAppManifest");
    check("the browser fetched the linked manifest", new URL(manifest.url).pathname === "/manifest.webmanifest", manifest.url && new URL(manifest.url).pathname);
    check("the browser parsed the manifest without errors", manifest.errors.length === 0, manifest.errors);
    const declared = JSON.parse(manifest.data);
    check("the manifest declares a standalone application with a start URL and 192 px and 512 px icons", declared.display === "standalone" && declared.start_url === "/" && ["192x192", "512x512"].every((sizes) => declared.icons.some((icon) => icon.sizes === sizes)), { display: declared.display, start_url: declared.start_url });
    const installability = await cdp.send("Page.getInstallabilityErrors");
    check("the browser reports no installability error", installability.installabilityErrors.length === 0, installability.installabilityErrors);
    await cdp.detach();

    // The session of this run is opened on the first fixture machine through the Hub API; the page is what is tested.
    const inventory = await until(
      async () => (await hub.read(`/hub/v2/machines?projectId=${fixture.projectId}`)).machines.find((entry) => entry.machineId === machine.machineId),
      (entry) => entry?.connected && entry.inventory?.checkouts.some((checkout) => checkout.checkoutId === machine.checkoutId && checkout.agentProfiles.some((profile) => profile.profileId === PROFILE && profile.readiness === "ready")),
      40000,
      "the fixture machine published a ready profile",
    );
    const checkout = inventory.inventory.checkouts.find((entry) => entry.checkoutId === machine.checkoutId);
    const profile = checkout.agentProfiles.find((entry) => entry.profileId === PROFILE);
    const created = await hub.write(`${projectPath}/sessions`, {
      machineId: machine.machineId,
      checkoutId: checkout.checkoutId,
      agentProfileId: PROFILE,
      expectedInventoryVersion: inventory.inventory.inventoryVersion,
      expectedHeadSha: checkout.headSha,
      capabilityDigest: profile.capabilityDigest,
      policyDigest: profile.policyDigest,
      title: sessionTitle,
    });
    sessionId = created.sessionId;
    cell.sessionId = sessionId;
    await until(sessionRecord, (record) => record.state === "idle", 40000, "the machine opened the session");
    const project = (await hub.read("/hub/v1/projects")).projects.find((entry) => entry.id === fixture.projectId);
    // A long document for the reader measurement, imported through the Hub API like the session above.
    if (narrow) await hub.write(`/hub/v1/projects/${fixture.projectId}/import`, { expectedVersion: project.version, sourceRevision: "mobile-pwa-reader-layout", documents: [{ path: LONG_DOCUMENT.path, kind: "wiki", content: LONG_DOCUMENT.content }] });

    // Step 2: the session list. On the way there a phone cell measures the project screens it passes.
    begin(2);
    await openMenu();
    await ui.click(sidebar.locator(".sidebar-projects").getByRole("button", { name: project.name, exact: true }), "project in the navigation");
    if (narrow) {
      // Project Overview: the name in the header, and the action of a section header.
      await page.locator(".project-overview").waitFor({ timeout: 20000 });
      const crumb = page.locator(".workspace-breadcrumb span.truncate");
      await crumb.waitFor({ timeout: 10000 });
      const nameBox = await crumb.boundingBox();
      cell.measured.projectName = { width: Math.round(nameBox.width * 100) / 100, minimum: MIN_PROJECT_NAME };
      expect(`the project name in the header is at least ${MIN_PROJECT_NAME} CSS pixels wide`, nameBox.width >= MIN_PROJECT_NAME, cell.measured.projectName);
      // The room for the name must not cost the way back to the list of projects, which at this width is this control alone.
      const projectsCrumb = page.locator(".workspace-breadcrumb").getByRole("button", { name: C.projects, exact: true });
      const crumbBox = (await projectsCrumb.isVisible()) ? await projectsCrumb.boundingBox() : null;
      cell.measured.projectsCrumb = crumbBox && { width: Math.round(crumbBox.width * 100) / 100, height: Math.round(crumbBox.height * 100) / 100 };
      expect(`the header keeps a visible control named for the list of projects, at least ${MIN_TARGET} by ${MIN_TARGET} CSS pixels`, !!crumbBox && crumbBox.width >= MIN_TARGET && crumbBox.height >= MIN_TARGET, cell.measured.projectsCrumb);
      const sectionButtons = page.locator(".project-section-header .hub-button");
      const sectionHeights = await sectionButtons.evaluateAll((buttons) => buttons.filter((button) => button.getClientRects().length).map((button) => Math.round(button.getBoundingClientRect().height * 100) / 100));
      cell.measured.sectionHeaderButtons = { count: sectionHeights.length, smallestHeight: sectionHeights.length ? Math.min(...sectionHeights) : null, minimum: MIN_TARGET };
      expect("the project Overview shows at least one section header action to measure", sectionHeights.length > 0, cell.measured.sectionHeaderButtons);
      expect(`every section header action of the project Overview is at least ${MIN_TARGET} CSS pixels tall`, sectionHeights.every((height) => height >= MIN_TARGET), sectionHeights);
      await screen("project-overview");

      // Documents reader: after scrolling, the sticky toolbar stays below the sticky back bar.
      await goTo(C.nav.documents);
      await ui.click(page.locator(".document-rows > button").filter({ hasText: LONG_DOCUMENT.title }), "document in the list");
      const toolbar = page.locator(".document-reader-toolbar");
      await toolbar.waitFor({ timeout: 20000 });
      const readerLayout = async () => page.evaluate(() => {
        const round = (value) => Math.round(value * 100) / 100;
        const bar = document.querySelector(".document-back-bar").getBoundingClientRect();
        const tools = document.querySelector(".document-reader-toolbar");
        const button = tools.querySelector("button");
        const box = button.getBoundingClientRect();
        // What a finger meets at the top edge and at the middle of the first toolbar button.
        const hit = (y) => { const element = document.elementFromPoint(box.left + box.width / 2, y); return element === button || button.contains(element); };
        return { scrollY: round(window.scrollY), backBarBottom: round(bar.bottom), toolbarTop: round(tools.getBoundingClientRect().top), buttonTop: round(box.top), buttonHeight: round(box.height), topEdgeIsTheButton: hit(box.top + 1), middleIsTheButton: hit(box.top + box.height / 2) };
      });
      const atRest = await readerLayout();
      await page.evaluate(() => window.scrollBy(0, 700));
      const scrolled = await until(readerLayout, (layout) => layout.scrollY > atRest.scrollY, 5000, "the reader scrolled");
      cell.measured.readerToolbar = { atRest, scrolled, overlap: Math.max(0, Math.round((scrolled.backBarBottom - scrolled.buttonTop) * 100) / 100) };
      expect("the reader scrolled far enough for the back bar and the toolbar to stick", scrolled.backBarBottom <= scrolled.toolbarTop + 1 && scrolled.toolbarTop < atRest.toolbarTop, cell.measured.readerToolbar);
      expect("after scrolling, the first toolbar button of the reader is not covered by the back bar", scrolled.buttonTop >= scrolled.backBarBottom - 0.5 && scrolled.topEdgeIsTheButton && scrolled.middleIsTheButton, cell.measured.readerToolbar);
      await screen("document-reader-scrolled");
    }
    await goTo(L.sessions);
    await sessionCard.waitFor({ timeout: 20000 });
    const listed = (await hub.read(`${projectPath}/sessions`)).sessions.find((entry) => entry.sessionId === sessionId);
    check("Hub lists the session for the project", !!listed, listed?.state);
    const stateLabel = () => sessionCard.locator(".hub-panel-header p").textContent();
    await until(stateLabel, (text) => text === L.states[listed.state], 15000, "the list shows the Hub state of the session");
    check("the list shows the session with the state Hub records", (await stateLabel()) === L.states[listed.state] && listed.state === "idle", { shown: await stateLabel(), hub: listed.state });
    await screen("session-list");

    // Step 4: send a message. The first turn runs before step 3 so that the transcript of step 3 has a turn to show.
    begin(4);
    await openSessionFromList();
    check("a fresh tab is an observer: Hub records no controller", (await sessionRecord()).controller === null);
    await screen("session-opened-as-observer");
    const controller = page.locator("#session-controller");
    await ui.click(controller.getByRole("button", { name: L.claim, exact: true }), L.claim);
    await controller.getByRole("button", { name: L.release, exact: true }).waitFor({ timeout: 20000 });
    const held = await until(sessionRecord, (record) => record.controller?.state === "held", 20000, "controller held");
    check("Hub records the controller claimed by the human operator", held.controller.actorKind === "human-operator", held.controller.actorKind);
    await screen("controller-claimed");
    const readBefore = hookCount("read_file");
    const first = await send("read seed.txt");
    await screen("message-sent");
    const firstRun = await runReaches(first.runId, (run) => TERMINAL.includes(run.state), "read turn finished");
    check("the turn completed: the Hub run record is succeeded", firstRun.state === "succeeded", firstRun.state);
    check("the machine ran the read exactly once", hookCount("read_file") - readBefore === 1, hookCount("read_file") - readBefore);
    await thread.getByText(TRIAL_REPLY).first().waitFor({ timeout: 30000 });
    await until(sessionRecord, (record) => record.state === "idle", 30000, "session idle after the turn");
    await screen("turn-completed");

    // Step 3: the session opens with its transcript.
    begin(3);
    await ui.click(page.getByRole("button", { name: L.chatBackToSessions }), L.chatBackToSessions);
    await sessionCard.waitFor({ timeout: 20000 });
    await openSessionFromList();
    await thread.getByText(TRIAL_REPLY).first().waitFor({ timeout: 30000 });
    const shown = await thread.locator("li.session-message").evaluateAll((items) => items.map((item) => ({ human: item.classList.contains("human"), assistant: item.classList.contains("assistant"), text: item.querySelector(".session-message-content")?.textContent ?? "" })));
    const turnAt = shown.findIndex((item) => item.human && item.text.includes(first.text));
    const replyAt = shown.findIndex((item) => item.assistant && item.text.includes(TRIAL_REPLY));
    check("the transcript shows the operator turn and then the assistant reply", turnAt >= 0 && replyAt > turnAt, { turnAt, replyAt, messages: shown.length });
    const history = (await hub.read(`${projectPath}/sessions/${sessionId}/history?before=latest`)).messages;
    const hubTurn = history.find((message) => message.role === "human" && message.text === first.text);
    const hubReply = history.find((message) => message.role === "assistant" && message.text.includes(TRIAL_REPLY));
    check("Hub history holds the same turn before the same reply", !!hubTurn && !!hubReply && hubTurn.historyCursor < hubReply.historyCursor, { turn: hubTurn?.historyCursor, reply: hubReply?.historyCursor });
    check("the header shows the state Hub records", (await workbench.locator(".session-header-meta span").first().textContent()) === L.states[(await sessionRecord()).state]);
    await screen("transcript");

    // Step 5: stop a running turn.
    begin(5);
    const sleeping = await send("cancel supervised sleep work");
    const marker = supervisedMarker(fixture.pid, machine.machine, turns.length);
    const sleepApproval = await waitingApproval(sleeping.runId);
    await screen("approval-waiting");
    await ui.click(sleepApproval.getByRole("button", { name: L.allowOnce, exact: true }), L.allowOnce);
    await until(() => processesWith(marker).length, (count) => count >= 1, 30000, "the supervised child is running");
    await runReaches(sleeping.runId, (run) => run.state === "running", "running");
    await stopButton.waitFor({ timeout: 20000 });
    await until(() => stopButton.isEnabled(), Boolean, 20000, "stop enabled");
    await screen("turn-running");
    await ui.click(stopButton, L.chatStop);
    const stopped = await runReaches(sleeping.runId, (run) => TERMINAL.includes(run.state), "stopped", 60000);
    check("the Hub run record ends cancelled", stopped.state === "cancelled", stopped.state);
    check("Hub recorded the cancellation request", !!stopped.cancelRequested);
    check("the supervised child is gone", processesWith(marker).length === 0, processesWith(marker).length);
    await until(sessionRecord, (record) => record.state === "idle" && record.activeRunId === null, 40000, "session idle after the stop");
    await until(() => stopButton.count(), (count) => count === 0, 20000, "the stop control left the composer");
    await screen("turn-stopped");

    // Step 6: allow an approval once.
    begin(6);
    const patchesBefore = hookCount("apply_patch");
    const filesBeforePatch = checkoutFiles();
    const approved = await send("write an approved native patch");
    const approvedFile = path.join(machine.cwd, `trial-edit-${turns.length}.txt`);
    const approveCard = await waitingApproval(approved.runId);
    check("the approval names the file it would write", (await approveCard.textContent()).includes(path.basename(approvedFile)));
    check("nothing is written before the answer", !existsSync(approvedFile));
    await screen("patch-approval-waiting");
    await ui.click(approveCard.getByRole("button", { name: L.allowOnce, exact: true }), L.allowOnce);
    const applied = await runReaches(approved.runId, (run) => TERMINAL.includes(run.state), "approved patch finished", 60000);
    check("the Hub run record is succeeded", applied.state === "succeeded", applied.state);
    check("Hub records one approval, allowed once and applied", applied.approvals.length === 1 && applied.approvals[0].decision === "allow-once" && applied.approvals[0].status === "applied", applied.approvals.map((approval) => [approval.decision, approval.status]));
    check("the patch is on the machine with its exact content", existsSync(approvedFile) && readFileSync(approvedFile, "utf8") === `deterministic native edit ${turns.length}\n`);
    check("the machine called the patch tool exactly once", hookCount("apply_patch") - patchesBefore === 1, hookCount("apply_patch") - patchesBefore);
    const filesAfterPatch = checkoutFiles();
    check("the checkout gained that one file and nothing else changed", filesAfterPatch.length === filesBeforePatch.length + 1 && filesBeforePatch.every((file) => filesAfterPatch.includes(file)), { before: filesBeforePatch.length, after: filesAfterPatch.length });
    await until(() => approvalDock.locator("[data-chat-approval=waiting]").count(), (count) => count === 0, 20000, "the approval left the dock");
    await until(sessionRecord, (record) => record.state === "idle", 40000, "session idle after the approved patch");
    await screen("patch-applied");

    // Step 7: deny an approval.
    begin(7);
    const patchesBeforeDenial = hookCount("apply_patch");
    const filesBeforeDenial = checkoutFiles();
    const denied = await send("write a denied native patch");
    const deniedFile = path.join(machine.cwd, `trial-edit-${turns.length}.txt`);
    const denyCard = await waitingApproval(denied.runId);
    check("the approval names the file it would write", (await denyCard.textContent()).includes(path.basename(deniedFile)));
    await screen("patch-denial-waiting");
    await ui.click(denyCard.getByRole("button", { name: L.deny, exact: true }), L.deny);
    const refused = await runReaches(denied.runId, (run) => TERMINAL.includes(run.state), "denied patch finished", 60000);
    // The status of an approval says how far its answer travelled: "applied" means the machine acted on the answer.
    check("Hub records one approval, answered deny, and the machine acted on that answer", refused.approvals.length === 1 && refused.approvals[0].decision === "deny" && refused.approvals[0].status === "applied", { run: refused.state, approvals: refused.approvals.map((approval) => [approval.decision, approval.status]) });
    check("no file appears on the machine", !existsSync(deniedFile));
    check("the machine asked for the patch tool once and stopped at the answer", hookCount("apply_patch") - patchesBeforeDenial === 1, hookCount("apply_patch") - patchesBeforeDenial);
    const filesAfterDenial = checkoutFiles();
    check("the checkout holds exactly the files and contents it held before the denied turn", filesAfterDenial.length === filesBeforeDenial.length && filesAfterDenial.every((file, at) => file === filesBeforeDenial[at]), { before: filesBeforeDenial.length, after: filesAfterDenial.length });
    await until(sessionRecord, (record) => record.state === "idle", 40000, "session idle after the denial");
    check("the earlier approved patch is still the only one", existsSync(approvedFile) && !existsSync(deniedFile));
    await screen("patch-denied");

    // Step 8: the data access statement.
    begin(8);
    const statementTrigger = page.locator(".workspace-header").getByRole("button", { name: C.dataAccess.open, exact: true });
    await ui.click(statementTrigger, C.dataAccess.open);
    const statement = page.getByRole("dialog", { name: C.dataAccess.title });
    await statement.waitFor({ timeout: 10000 });
    const statementText = await statement.textContent();
    check("the statement lists every reader, the operator of the server among them", Object.values(C.dataAccess.statements).every((sentence) => statementText.includes(sentence)));
    const dialogBox = await statement.boundingBox();
    expect("the statement panel is inside the viewport", dialogBox.x >= 0 && dialogBox.x + dialogBox.width <= viewport.width + 1, dialogBox);
    await screen("data-access-open");
    await ui.click(statement.getByRole("button", { name: C.dataAccess.close, exact: true }), `${C.dataAccess.close} (data access statement)`);
    await statement.waitFor({ state: "hidden", timeout: 10000 });
    check("the statement closed and focus returned to its control", await statementTrigger.evaluate((element) => element === document.activeElement && element.getAttribute("aria-expanded") === "false"));
    await screen("data-access-closed");

    // Step 9: what the caches hold after the flows.
    begin(9);
    const needles = [...turns, TRIAL_REPLY, sessionTitle];
    const served = await (await context.request.get(fixture.origin + "/sw.js")).text();
    const shellSource = /^const SHELL = (\[.*\]);$/m.exec(served);
    check("the served /sw.js carries its shell list", !!shellSource);
    const shellEntries = JSON.parse(shellSource[1]);
    check("the shell list pairs each path with a content digest", shellEntries.length > 1 && shellEntries.every((entry) => Array.isArray(entry) && entry.length === 2 && typeof entry[0] === "string" && entry[0].startsWith("/") && /^[0-9a-f]{64}$/.test(entry[1])), shellEntries.length);
    const shell = shellEntries.map(([entryPath]) => entryPath);
    const shellDigests = Object.fromEntries(shellEntries);
    check("the shell list names the page and its assets", shell.includes("/") && new Set(shell).size === shell.length, shell.length);
    const readCaches = (wanted, from = page) => from.evaluate(async (texts) => {
      const entries = [];
      for (const name of await window.caches.keys()) {
        const cache = await window.caches.open(name);
        for (const request of await cache.keys()) {
          const url = new URL(request.url);
          const bytes = await (await cache.match(request)).arrayBuffer();
          const body = new window.TextDecoder().decode(bytes);
          const digest = Array.from(new Uint8Array(await window.crypto.subtle.digest("SHA-256", bytes)), (byte) => byte.toString(16).padStart(2, "0")).join("");
          entries.push({ cache: name, origin: url.origin === window.location.origin, path: url.pathname + url.search, digest, found: texts.filter((text) => body.includes(text)).length });
        }
      }
      return entries;
    }, wanted);
    const checkCaches = async (when) => {
      const entries = await readCaches(needles);
      check(`${when}: one cache holds the whole shell`, new Set(entries.map((entry) => entry.cache)).size === 1 && entries.length === shell.length, { caches: [...new Set(entries.map((entry) => entry.cache))].length, entries: entries.length, shell: shell.length });
      check(`${when}: every cache entry is a path of the shell list`, entries.every((entry) => entry.origin && shell.includes(entry.path)), entries.filter((entry) => !entry.origin || !shell.includes(entry.path)).map((entry) => entry.path));
      check(`${when}: every cached body has the content digest the worker script names for its path`, entries.every((entry) => entry.digest === shellDigests[entry.path]), entries.filter((entry) => entry.digest !== shellDigests[entry.path]).map((entry) => entry.path));
      check(`${when}: no cache entry is under /hub/`, entries.every((entry) => !entry.path.startsWith("/hub/")));
      check(`${when}: no cached body contains a turn text, the assistant reply or the session title`, entries.every((entry) => entry.found === 0), entries.filter((entry) => entry.found).map((entry) => entry.path));
      return entries.length;
    };
    check("the session text of this run reached the page", needles.every((text) => text.length > 10) && (await thread.textContent()).includes(turns[0]));
    cell.cacheEntries = await checkCaches("after the flows");

    // Step 10: offline and back.
    begin(10);
    await context.setOffline(true);
    await page.reload({ waitUntil: "load" });
    await page.locator(".brand").first().waitFor({ timeout: 20000 });
    await page.getByRole("heading", { level: 1, name: C.auth.title }).waitFor({ timeout: 20000 });
    check("offline, the application shell renders from the cache", await page.evaluate(() => window.navigator.onLine === false && document.styleSheets.length > 0 && document.getElementById("root").childElementCount > 0));
    check("offline, the application shows its connection error", await page.getByText(C.errors["network-error"]).isVisible());
    const offlineText = await page.locator("body").textContent();
    check("offline, no session data is shown", needles.every((text) => !offlineText.includes(text)));
    mkdirSync(shotsDir, { recursive: true });
    const offlineShot = path.join(shotsDir, `${id}-step10-offline.png`);
    await page.screenshot({ path: offlineShot, fullPage: true });
    current.screenshots.push(offlineShot);
    await context.setOffline(false);
    await page.reload({ waitUntil: "load" });
    await workbench.getByRole("heading", { level: 1, name: sessionTitle, exact: true }).waitFor({ timeout: 30000 });
    await thread.getByText(turns[0]).first().waitFor({ timeout: 30000 });
    check("back online, the page shows the session from Hub again", (await sessionRecord()).sessionId === sessionId);
    check("back online, the worker still controls the page", await page.evaluate(() => window.navigator.serviceWorker.controller !== null));
    await checkCaches("after the offline reload");

    // Steps 11 to 17: the session library. Only a person can own a synced session, and the fixture above signs in with
    // a shared token, so these steps run against a second Hub process that has per-person sign-in: the page is signed
    // in as the owner of three of its sessions, and a second person owns two more.
    begin(11);
    libraryFixture = await startLibraryFixture();
    libraryProfileDir = mkdtempSync(path.join(tmpdir(), "keryx-mobile-pwa-library-profile-"));
    libraryContext = await library.chromium.launchPersistentContext(libraryProfileDir, { ...library.launchOptions, ...device, args: libraryBrowserArgs(libraryFixture) });
    await libraryContext.addInitScript(setLocale, lang);
    const view = libraryContext.pages()[0] ?? (await libraryContext.newPage());
    watch(view, "personal");
    activePage = view;
    const S = libraryFixture.sessions;
    const collection = `/hub/v1/projects/${libraryFixture.projectId}/synced-sessions`;
    /** What the Hub answers the signed-in person for a route, asked from the page as the application asks. */
    const stored = (route) => view.evaluate(async (target) => {
      const response = await window.fetch(target, { headers: { "X-Requested-With": "XMLHttpRequest" }, cache: "no-store" });
      return { status: response.status, body: await response.json() };
    }, route);
    const visibilityOnHub = async (session) => (await stored(`${collection}/${session.id}`)).body.session?.visibility;
    const region = view.locator(".session-library");
    const openSession = view.locator(".session-library-session");
    const rows = view.locator(".session-library-row");
    const rowOf = (session) => view.getByTestId(`synced-session-${session.id}`);
    const rowVisibility = (session) => rowOf(session).locator(".session-library-visibility").textContent();
    const transcript = view.locator(".session-library-transcript");
    const lines = transcript.locator("li.session-message");
    const controls = openSession.locator(".session-library-controls");
    const choice = (visibility) => controls.getByRole("group", { name: Lib.visibilityLabel }).getByRole("button", { name: Lib.visibilityChoice[visibility], exact: true });
    const confirmation = controls.locator(".session-library-confirm");
    const sessionAnnouncer = view.getByTestId("synced-session-announcer");
    const listHeading = region.getByRole("heading", { level: 1, name: Lib.title, exact: true });
    const openFromList = async (session, label) => {
      await ui.click(rowOf(session).locator(".session-library-open"), label);
      await openSession.getByRole("heading", { level: 1, name: session.title, exact: true }).waitFor({ timeout: 20000 });
    };
    const backToList = async () => {
      await ui.click(openSession.getByRole("button", { name: Lib.back }), Lib.back);
      await listHeading.waitFor({ timeout: 20000 });
    };
    /** No field to write in and no send control anywhere in the open session. */
    const composerParts = async () => ({
      composer: await view.locator(".session-composer").count(),
      fields: await openSession.locator("textarea, input, select, [contenteditable]:not([contenteditable=false])").count(),
      send: await openSession.getByRole("button", { name: L.send, exact: true }).count(),
    });
    /**
     * A screen of one region of the page: no horizontal scroll of the document, every control of the region at the
     * touch size, then the pictures. `noun` names the region in the assertions and `measures` receives the numbers.
     */
    const regionScreen = (region, noun, measures) => async (name, options) => {
      const scroll = await view.evaluate(() => ({ scrollWidth: document.documentElement.scrollWidth, clientWidth: document.documentElement.clientWidth }));
      expect(`${name}: the document has no horizontal scroll (scrollWidth <= clientWidth)`, scroll.scrollWidth <= scroll.clientWidth, scroll);
      const sizes = await controlSizes(view, region);
      const small = sizes.filter((size) => size.width < TOUCH_SIZE || size.height < TOUCH_SIZE);
      measures[name] = { ...scroll, controls: sizes.length, smallestWidth: Math.min(...sizes.map((size) => size.width)), smallestHeight: Math.min(...sizes.map((size) => size.height)), touchSize: TOUCH_SIZE };
      expect(`${name}: ${noun} shows controls to measure`, sizes.length > 0, sizes.length);
      if (narrow) expect(`${name}: every button, link, form control and fold of ${noun} is at least ${TOUCH_SIZE} by ${TOUCH_SIZE} CSS pixels`, small.length === 0, small.slice(0, 8));
      await screen(name, options);
    };
    const libraryScreen = regionScreen(".session-library", "the library", cell.measured.library);

    await view.goto(libraryFixture.origin + "/");
    await view.locator("#hub-sidebar").waitFor({ state: "attached", timeout: 30000 });
    const principal = (await stored("/hub/v1/session")).body.principal;
    check("the page is signed in as one person, not with a shared token", principal?.kind === "human" && !!principal.subject && principal.email === libraryFixture.people.owner, { kind: principal?.kind, role: principal?.role, perPerson: !!principal?.subject });
    // The worker is waited for here so that what step 16 reads from Cache Storage is what an installed worker stored.
    await until(
      () => view.evaluate(async () => (await window.navigator.serviceWorker.getRegistrations()).map((registration) => registration.active?.state ?? "not active")),
      (states) => states.length === 1 && states[0] === "activated",
      30000,
      "the service worker of the library Hub is activated",
    );
    await openMenu();
    await ui.click(view.locator("#hub-sidebar .sidebar-projects").getByRole("button", { name: libraryFixture.projectName, exact: true }), "library project in the navigation");
    await goTo(Lib.nav);
    await listHeading.waitFor({ timeout: 20000 });
    await rowOf(S.long).waitFor({ timeout: 20000 });
    const readRows = () => rows.evaluateAll((items) => items.map((item) => ({
      id: item.dataset.testid.replace("synced-session-", ""),
      title: item.querySelector(".session-library-open").textContent,
      yours: item.querySelector(".session-library-badge")?.textContent ?? null,
      visibility: item.querySelector(".session-library-visibility").textContent,
    })));
    const listedOnHub = async () => (await stored(`${collection}?limit=50`)).body.sessions.map((session) => session.id);
    const firstRows = await readRows();
    const visible = [S.long, S.shared, S.doomed, S.member];
    check("the list shows exactly the sessions the Hub lists for this person, in the Hub's order", JSON.stringify(firstRows.map((row) => row.id)) === JSON.stringify(await listedOnHub()), firstRows.map((row) => row.title));
    check("the list holds the person's private and shared sessions and the other person's shared one", firstRows.length === visible.length && visible.every((session) => firstRows.some((row) => row.id === session.id && row.title === session.title)), firstRows.length);
    check("another person's private session is not listed", !firstRows.some((row) => row.id === S.memberPrivate.id) && !(await region.textContent()).includes(S.memberPrivate.title));
    check("each row names who can read the session and marks the person's own", visible.every((session) => {
      const row = firstRows.find((entry) => entry.id === session.id);
      return row.visibility === Lib.visibilityShown[session.visibility] && row.yours === (session.ownedBy === "owner" ? Lib.yours : null);
    }), firstRows.map((row) => [row.visibility, row.yours]));
    check("a per-person sign-in is not told that it is a shared one", !(await region.textContent()).includes(Lib.sharedSignIn));
    await libraryScreen("library-list");

    // Step 12: the long session.
    begin(12);
    await openFromList(S.long, "session row in the library");
    const address = new URL(view.url()).searchParams;
    check("the address names the library view and the stored session", address.get("view") === "library" && address.get("synced") === S.long.id, { view: address.get("view") });
    await until(() => lines.count(), (count) => count >= ARCHIVE_PAGE, 20000, "the first archive page is shown");
    check(`the first archive page shows ${ARCHIVE_PAGE} lines of the ${LIBRARY_ARCHIVE_LINES} the Hub holds`, (await lines.count()) === ARCHIVE_PAGE && (await stored(`${collection}/${S.long.id}`)).body.session.nextSeq === LIBRARY_ARCHIVE_LINES, await lines.count());
    check("the open transcript has no composer", Object.values(await composerParts()).every((count) => count === 0), await composerParts());
    await libraryScreen("library-session-opened", { fullPage: false });
    const headings = (text) => transcript.locator(".session-message-header strong", { hasText: text });
    const fold = (label) => transcript.locator("details.session-library-fold").filter({ has: view.locator("summary", { hasText: label }) });
    const transcriptText = await transcript.textContent();
    check("the transcript starts with the first stored line", (await lines.first().textContent()).includes(LIBRARY_TEXT.first));
    check("long unbroken text of a user and of an assistant line is shown whole", transcriptText.includes(LIBRARY_TEXT.unbroken) && transcriptText.includes(LIBRARY_TEXT.unbroken.toUpperCase()));
    const callFold = fold(phrase(Lib.toolCall, { name: LIBRARY_TEXT.toolName }));
    check("the tool call is shown as a fold named for its tool", (await callFold.count()) === 1, await callFold.count());
    const outputFolds = fold(Lib.toolOutput);
    check("both tool results are shown, each with its output folded", (await headings(Lib.toolResult).count()) === 2 && (await outputFolds.count()) === 2, { headings: await headings(Lib.toolResult).count(), folds: await outputFolds.count() });
    const withheld = transcript.locator(".session-library-withheld");
    check("the withheld output says that the rest stayed on the origin machine", (await withheld.count()) === 1 && (await withheld.textContent()) === Lib.outputWithheld, await withheld.count());
    check("the compaction line is shown as a summary of earlier history", (await headings(Lib.compaction).count()) === 1 && transcriptText.includes(LIBRARY_TEXT.compaction), await headings(Lib.compaction).count());
    check("a line of an unknown shape is kept as folded text", (await fold(Lib.unknownLine).count()) === 1, await fold(Lib.unknownLine).count());
    await transcript.getByRole("heading", { level: 2, name: Lib.transcript, exact: true }).scrollIntoViewIfNeeded();
    await libraryScreen("library-transcript", { fullPage: false });
    await ui.click(callFold.locator("summary"), "tool call fold");
    check("the opened tool call shows its arguments", (await callFold.locator("pre").textContent()) === LIBRARY_TEXT.toolArguments && (await callFold.locator("pre").isVisible()));
    await ui.click(outputFolds.first().locator("summary"), "tool output fold");
    check("the opened tool result shows its output", (await outputFolds.first().locator("pre").textContent()) === LIBRARY_TEXT.toolOutput && (await outputFolds.first().locator("pre").isVisible()));
    await libraryScreen("library-transcript-folds-open", { fullPage: false });
    const moreLines = transcript.getByRole("button", { name: Lib.showMoreLines, exact: true });
    await ui.click(moreLines, Lib.showMoreLines);
    await until(() => lines.count(), (count) => count > ARCHIVE_PAGE, 20000, "Show more added the second archive page");
    check("Show more loads the next archive page below the first", (await lines.count()) === 2 * ARCHIVE_PAGE && (await lines.first().textContent()).includes(LIBRARY_TEXT.first), await lines.count());
    await ui.click(moreLines, Lib.showMoreLines);
    await until(() => lines.count(), (count) => count > 2 * ARCHIVE_PAGE, 20000, "Show more added the last archive page");
    check("the last page ends with the last stored line, and Show more is gone", (await lines.count()) === LIBRARY_ARCHIVE_LINES && (await lines.last().textContent()).includes(LIBRARY_TEXT.last) && (await moreLines.count()) === 0, { lines: await lines.count(), showMore: await moreLines.count() });
    await libraryScreen("library-transcript-end", { fullPage: false });

    // Step 13: who can read the session.
    begin(13);
    const pressed = async () => ({ private: await choice("private").getAttribute("aria-pressed"), project: await choice("project").getAttribute("aria-pressed") });
    check("the session starts private, on the page and on the Hub", (await pressed()).private === "true" && (await pressed()).project === "false" && (await visibilityOnHub(S.long)) === "private", await pressed());
    await ui.click(choice("project"), Lib.visibilityChoice.project);
    await confirmation.waitFor({ timeout: 10000 });
    check("sharing asks first and names the session and who will read it", (await confirmation.locator("p").textContent()) === phrase(Lib.shareConfirm, { title: S.long.title }));
    check("nothing is shared before the confirmation", (await visibilityOnHub(S.long)) === "private");
    await libraryScreen("library-share-confirmation", { fullPage: false });
    await ui.click(confirmation.getByRole("button", { name: Lib.cancel, exact: true }), `${Lib.cancel} (sharing)`);
    await confirmation.waitFor({ state: "detached", timeout: 10000 });
    check("a cancelled confirmation shares nothing", (await visibilityOnHub(S.long)) === "private" && (await pressed()).private === "true");
    await ui.click(choice("project"), Lib.visibilityChoice.project);
    await ui.click(confirmation.getByRole("button", { name: Lib.shareConfirmAction, exact: true }), Lib.shareConfirmAction);
    await until(() => sessionAnnouncer.textContent(), (text) => text === phrase(Lib.visibilityChanged.project, { title: S.long.title }), 20000, "the page says the session is shared");
    check("the Hub records the session as shared with the project", (await visibilityOnHub(S.long)) === "project");
    check("the control and the facts of the open session show the new visibility", (await pressed()).project === "true" && (await pressed()).private === "false" && (await openSession.locator(".hub-page-heading .session-library-visibility").textContent()) === Lib.visibilityShown.project && (await confirmation.count()) === 0, await pressed());
    await libraryScreen("library-session-shared", { fullPage: false });
    await backToList();
    await until(() => rowVisibility(S.long), (text) => text === Lib.visibilityShown.project, 20000, "the list shows the session as shared");
    check("the list shows the session as shared with the project", (await rowVisibility(S.long)) === Lib.visibilityShown.project);
    await libraryScreen("library-list-after-sharing");
    await openFromList(S.long, "session row in the library");
    await ui.click(choice("private"), Lib.visibilityChoice.private);
    await until(() => sessionAnnouncer.textContent(), (text) => text === phrase(Lib.visibilityChanged.private, { title: S.long.title }), 20000, "the page says only the owner can read the session");
    check("making a session private asks nothing and the Hub records it", (await confirmation.count()) === 0 && (await visibilityOnHub(S.long)) === "private" && (await pressed()).private === "true", await pressed());
    await backToList();
    await until(() => rowVisibility(S.long), (text) => text === Lib.visibilityShown.private, 20000, "the list shows the session as private");
    check("the list shows the session as private again", (await rowVisibility(S.long)) === Lib.visibilityShown.private);
    await libraryScreen("library-list-private-again");

    // Step 14: delete.
    begin(14);
    await openFromList(S.doomed, "row of the session to delete");
    await ui.click(controls.getByRole("button", { name: Lib.delete, exact: true }), Lib.delete);
    await confirmation.waitFor({ timeout: 10000 });
    check("deleting asks first and says what is removed and what stays", (await confirmation.locator("p").textContent()) === phrase(Lib.deleteConfirm, { title: S.doomed.title }));
    check("nothing is deleted before the confirmation", (await stored(`${collection}/${S.doomed.id}`)).status === 200);
    await libraryScreen("library-delete-confirmation", { fullPage: false });
    await ui.click(confirmation.getByRole("button", { name: Lib.deleteConfirmAction, exact: true }), Lib.deleteConfirmAction);
    await listHeading.waitFor({ timeout: 20000 });
    await until(() => view.getByTestId("session-library-announcer").textContent(), (text) => text === phrase(Lib.deletedNotice, { title: S.doomed.title }), 20000, "the list says the session was deleted");
    await until(() => rowOf(S.doomed).count(), (count) => count === 0, 20000, "the row of the deleted session is gone");
    const deleted = await stored(`${collection}/${S.doomed.id}`);
    check("the Hub holds a tombstone of the owner's delete in place of the session", deleted.status === 410 && deleted.body.error?.code === "session-deleted" && deleted.body.error.tombstone?.deletedBy === "owner", { status: deleted.status, code: deleted.body.error?.code });
    const rowsAfterDelete = await readRows();
    check("the row is gone and the other three sessions are still listed, as on the Hub", rowsAfterDelete.length === 3 && !rowsAfterDelete.some((row) => row.id === S.doomed.id) && JSON.stringify(rowsAfterDelete.map((row) => row.id)) === JSON.stringify(await listedOnHub()), rowsAfterDelete.map((row) => row.title));
    await libraryScreen("library-list-after-delete");

    // Step 15: a session of another person.
    begin(15);
    await openFromList(S.member, "row of another person's session");
    await until(() => lines.count(), (count) => count === S.member.lines, 20000, "the transcript of the other person's session is shown");
    check("the session names its owner, who is not the signed-in person", (await openSession.locator(".hub-page-heading .session-library-facts").textContent()).includes(phrase(Lib.owner, { owner: libraryFixture.people.member })));
    const ownerParts = {
      panel: await controls.count(),
      heading: await openSession.getByRole("heading", { name: Lib.controlsTitle, exact: true }).count(),
      visibility: await openSession.getByRole("group", { name: Lib.visibilityLabel }).count(),
      choices: await openSession.getByRole("button", { name: new RegExp(`^(${Lib.visibilityChoice.private}|${Lib.visibilityChoice.project})$`) }).count(),
      delete: await openSession.getByRole("button", { name: Lib.delete, exact: true }).count(),
    };
    check("another person's session shows no visibility control and no delete", Object.values(ownerParts).every((count) => count === 0), ownerParts);
    check("another person's session has no composer either", Object.values(await composerParts()).every((count) => count === 0), await composerParts());
    await libraryScreen("library-other-persons-session");
    await backToList();

    // Step 16: what the browser keeps of the library.
    begin(16);
    const libraryTexts = [...Object.values(S).flatMap((session) => [session.id, session.title]), LIBRARY_TEXT.first, LIBRARY_TEXT.unbroken, LIBRARY_TEXT.compaction, LIBRARY_TEXT.last];
    const libraryCaches = await readCaches(libraryTexts, view);
    check("the installed worker filled a cache, so the next two assertions read real entries", libraryCaches.length > 1 && libraryCaches.some((entry) => entry.path === "/"), libraryCaches.length);
    check("no cache entry is under /hub/", libraryCaches.every((entry) => entry.origin && !entry.path.startsWith("/hub/")), libraryCaches.filter((entry) => !entry.origin || entry.path.startsWith("/hub/")).map((entry) => entry.path));
    check("no cached body holds a session id, a session title or a stored line", libraryCaches.every((entry) => entry.found === 0), libraryCaches.filter((entry) => entry.found).map((entry) => entry.path));
    const stores = await view.evaluate(async (texts) => {
      const dump = (storage) => Object.keys(storage).map((key) => key + "\n" + storage.getItem(key)).join("\n");
      const kept = dump(window.localStorage) + "\n" + dump(window.sessionStorage);
      return { localKeys: Object.keys(window.localStorage), sessionKeys: Object.keys(window.sessionStorage), found: texts.filter((text) => kept.includes(text)).length, databases: (await window.indexedDB.databases()).map((database) => database.name) };
    }, libraryTexts);
    check("localStorage and sessionStorage hold nothing of a session", stores.found === 0, { localKeys: stores.localKeys, sessionKeys: stores.sessionKeys });
    check("the page opened no IndexedDB database", stores.databases.length === 0, stores.databases);
    cell.measured.library.stores = { cacheEntries: libraryCaches.length, localKeys: stores.localKeys, sessionKeys: stores.sessionKeys, databases: stores.databases };

    // Step 17: the library opened without a connection. The shell is loaded first, with no library data in the page.
    begin(17);
    await view.goto(`${libraryFixture.origin}/?project=${libraryFixture.projectId}`);
    await view.locator(".project-overview").waitFor({ timeout: 30000 });
    await libraryContext.setOffline(true);
    await goTo(Lib.nav);
    await listHeading.waitFor({ timeout: 20000 });
    const retry = region.getByRole("button", { name: C.retry, exact: true });
    const offered = await retry.waitFor({ timeout: 15000 }).then(() => true, () => false);
    const libraryOfflineText = (await region.textContent()) ?? "";
    expect("offline, the library says the sessions could not be loaded, names the connection error and offers Retry", offered && libraryOfflineText.includes(Lib.loadFailed) && libraryOfflineText.includes(Lib.errors["network-error"]), { retryOffered: offered, loadFailed: libraryOfflineText.includes(Lib.loadFailed), connectionError: libraryOfflineText.includes(Lib.errors["network-error"]), loading: libraryOfflineText.includes(C.loading), online: await view.evaluate(() => window.navigator.onLine) });
    check("offline, no session is shown", (await rows.count()) === 0 && Object.values(S).every((session) => !libraryOfflineText.includes(session.title)), await rows.count());
    await libraryScreen("library-offline");
    if (offered) await measured(retry, C.retry);
    const listRequests = [];
    view.on("request", (request) => {
      if (new URL(request.url()).pathname === collection) listRequests.push(Date.now());
    });
    await libraryContext.setOffline(false);
    // Decision: the library does not read the list again by itself when the connection returns; Retry does. So a
    // short wait after the return must show no list request, and the press of Retry must be followed by one.
    await view.waitForTimeout(1000);
    const requestsBeforeRetry = listRequests.length;
    const pressedAt = offered && (await retry.click({ timeout: 5000 }).then(() => Date.now(), () => null));
    await rowOf(S.long).waitFor({ timeout: 20000 });
    const requestsAfterRetry = listRequests.length - requestsBeforeRetry;
    cell.measured.library.backOnline = { retryPressed: !!pressedAt, listRequests: listRequests.length, requestsBeforeRetry, requestsAfterRetry };
    expect("back online, Retry was pressed and the list was asked for after the press", !!pressedAt && requestsAfterRetry > 0, cell.measured.library.backOnline);
    expect("back online, the list was not asked for again before Retry was pressed", requestsBeforeRetry === 0, cell.measured.library.backOnline);
    check("back online, the list is loaded and the error is gone", (await rows.count()) === 3 && (await retry.count()) === 0, { rows: await rows.count(), retry: await retry.count() });
    await libraryScreen("library-online-again");

    // Steps 18 to 23: notifications. They need a person's own sign-in on an HTTPS origin, so they stay on the library
    // Hub, which has push available by default: an HTTPS public origin and the built-in list of push services.
    begin(18);
    const origin = libraryFixture.origin;
    const pushRegion = view.getByTestId("push-settings");
    const pushHeading = pushRegion.getByRole("heading", { level: 1, name: P.title, exact: true });
    const pushAnnouncer = view.getByTestId("push-announcer");
    const enableButton = pushRegion.getByRole("button", { name: P.enable, exact: true });
    const nameField = pushRegion.getByLabel(P.deviceName);
    const pushScreen = regionScreen("[data-testid=push-settings]", "the notifications page", cell.measured.push);
    const permissionNow = () => view.evaluate(() => window.Notification.permission);
    const devicesOnHub = async () => (await stored(pushSubscriptionsPath())).body.subscriptions;
    /** What the browser holds: the origin and digest of its subscription for the evidence, the rest for this script only. */
    const browserSubscription = () => view.evaluate(async () => {
      const subscription = await (await window.navigator.serviceWorker.getRegistration()).pushManager.getSubscription();
      if (!subscription) return null;
      const hash = await window.crypto.subtle.digest("SHA-256", new window.TextEncoder().encode(subscription.endpoint));
      const keys = subscription.toJSON().keys ?? {};
      return { serviceOrigin: new URL(subscription.endpoint).origin, digest: Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join(""), secrets: [subscription.endpoint, keys.p256dh, keys.auth].filter(Boolean) };
    });
    const openNotifications = async () => {
      const menu = view.locator("details.workspace-preferences");
      await ui.click(menu.locator("summary"), C.interfaceSettings);
      await ui.click(menu.getByRole("button", { name: P.menu, exact: true }), `menu: ${P.menu}`);
      await pushHeading.waitFor({ timeout: 20000 });
    };
    const reloadNotifications = async () => {
      await view.reload({ waitUntil: "load" });
      await pushHeading.waitFor({ timeout: 30000 });
    };
    // Counted in this script, not in the page: the count survives a reload and no browser store is written for it.
    let permissionRequests = 0;
    await libraryContext.exposeBinding("keryxJourneyPermissionRequested", () => { permissionRequests += 1; });
    await libraryContext.addInitScript(() => {
      const ask = window.Notification?.requestPermission;
      if (!ask) return;
      window.Notification.requestPermission = function requestPermission(...parameters) {
        void window.keryxJourneyPermissionRequested();
        return ask.apply(this, parameters);
      };
    });
    await view.reload({ waitUntil: "load" });
    await view.locator("#hub-sidebar").waitFor({ state: "attached", timeout: 30000 });
    const browserCdp = await libraryContext.newCDPSession(view);
    const setPermission = (setting) => browserCdp.send("Browser.setPermission", { permission: { name: "notifications" }, setting, origin });

    await openNotifications();
    const notificationsAddress = new URL(view.url());
    check("the address names the notifications view", notificationsAddress.origin === origin && notificationsAddress.pathname === "/" && notificationsAddress.searchParams.get("view") === "notifications", { path: notificationsAddress.pathname, view: notificationsAddress.searchParams.get("view") });
    const pushConfig = (await stored(pushConfigPath())).body;
    cell.measured.push.config = { available: pushConfig.available, reason: pushConfig.reason ?? null, publicKey: typeof pushConfig.publicKey === "string" };
    check("the Hub of the fixture has notifications available and gives its public key", pushConfig.available === true && typeof pushConfig.publicKey === "string", cell.measured.push.config);
    await enableButton.waitFor({ timeout: 20000 });
    cell.measured.push.permissionAtOpen = await permissionNow();
    check("opening the page asked for no permission: the browser still reports `default` and nothing called the prompt", cell.measured.push.permissionAtOpen === "default" && permissionRequests === 0, { permission: cell.measured.push.permissionAtOpen, permissionRequests });
    check("the off state says the device is off, names the device and offers Enable", (await pushRegion.getByText(P.off, { exact: true }).isVisible()) && (await nameField.isVisible()) && (await enableButton.isEnabled()));
    check("no device is listed, on the page and on the Hub", (await pushRegion.getByText(P.empty, { exact: true }).isVisible()) && (await devicesOnHub()).length === 0 && (await browserSubscription()) === null);
    await pushScreen("notifications-off");

    // Step 19: the permission denied for the origin.
    begin(19);
    await setPermission("denied");
    await reloadNotifications();
    check("the browser reports the permission as denied", (await permissionNow()) === "denied", await permissionNow());
    await pushRegion.getByText(P.denied, { exact: true }).waitFor({ timeout: 20000 });
    check("the page says notifications are blocked in the browser and offers neither Enable nor a device name", (await enableButton.count()) === 0 && (await nameField.count()) === 0, { enable: await enableButton.count(), name: await nameField.count() });
    check("the denied state asked for no permission and registered nothing", permissionRequests === 0 && (await devicesOnHub()).length === 0, { permissionRequests });
    await screen("notifications-denied");

    // Step 20: the permission granted for the origin, then Enable for real.
    begin(20);
    await setPermission("granted");
    await reloadNotifications();
    await enableButton.waitFor({ timeout: 20000 });
    const deviceName = `Journey device ${id}`;
    const otherName = `Other device ${"with_an_unbroken_name_".repeat(5)}`.slice(0, 100);
    const pushNeedles = [deviceName, otherName];
    await ui.fill(nameField, P.deviceName, deviceName);
    check("nothing asked for the permission before Enable is pressed", permissionRequests === 0, permissionRequests);
    await ui.click(enableButton, P.enable);
    const failures = [P.enableBrowserFailed, P.enableFailed, P.endpointRefused, P.limitReached, P.pushUnavailable, P.individualRequired, P.permissionDismissed, P.denied];
    const enabled = await until(async () => {
      if ((await pushAnnouncer.textContent()) === P.enabledNotice) return { on: true };
      const text = (await pushRegion.textContent()) ?? "";
      const shown = failures.find((sentence) => text.includes(sentence));
      return shown ? { on: false, shown } : null;
    }, Boolean, 60000, "Enable finished");
    check("pressing Enable asked the browser for the permission exactly once", permissionRequests === 1, permissionRequests);
    cell.measured.push.enabled = enabled.on;
    if (enabled.on) {
      const held = await browserSubscription();
      check("the browser holds a push subscription", !!held);
      pushNeedles.push(...held.secrets, held.digest);
      cell.measured.push.pushService = held.serviceOrigin;
      const listedDevices = await stored(pushSubscriptionsPath());
      const [device] = listedDevices.body.subscriptions;
      check("the Hub lists one device: this browser's subscription, with the name and the language of the page", listedDevices.body.subscriptions.length === 1 && device.deviceName === deviceName && device.endpointDigest === held.digest && device.locale === lang, { devices: listedDevices.body.subscriptions.length, locale: device?.locale });
      check("the Hub's list returns neither the endpoint nor a key of the subscription", held.secrets.every((secret) => !JSON.stringify(listedDevices.body).includes(secret)));
      const ownRow = view.getByTestId(`push-device-${device.id}`);
      const disableButton = ownRow.getByRole("button", { name: P.disable, exact: true });
      await ownRow.waitFor({ timeout: 20000 });
      check("the page lists the device, marked as this device, and says notifications are on", (await ownRow.textContent()).includes(deviceName) && (await ownRow.getByText(P.thisDevice, { exact: true }).isVisible()) && (await disableButton.isVisible()) && (await pushRegion.getByText(P.on, { exact: true }).isVisible()) && (await enableButton.count()) === 0);
      await pushScreen("notifications-on");

      // A second device of the same person, registered through the Hub route on the push service this browser uses.
      const added = await view.evaluate(async ({ route, serviceOrigin, name, locale }) => {
        const text = (bytes) => window.btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
        const pair = await window.crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
        const body = { endpoint: `${serviceOrigin}/journey-other-device/${window.crypto.randomUUID()}`, keys: { p256dh: text(await window.crypto.subtle.exportKey("raw", pair.publicKey)), auth: text(window.crypto.getRandomValues(new Uint8Array(16))) }, deviceName: name, locale };
        const response = await window.fetch(route, { method: "POST", headers: { "X-Requested-With": "XMLHttpRequest", "Content-Type": "application/json", "Idempotency-Key": window.crypto.randomUUID() }, body: JSON.stringify(body) });
        return { status: response.status, id: (await response.json()).subscription?.id };
      }, { route: pushSubscriptionsPath(), serviceOrigin: held.serviceOrigin, name: otherName, locale: lang });
      check("the Hub registered a second device of the person", added.status === 201 && !!added.id, added.status);
      await reloadNotifications();
      const otherRow = view.getByTestId(`push-device-${added.id}`);
      await otherRow.waitFor({ timeout: 20000 });
      await ownRow.waitFor({ timeout: 20000 });
      const revokeButton = otherRow.getByRole("button", { name: `${P.revoke}: ${otherName}`, exact: true });
      check("after a reload this browser's device is still the one marked, and the other device has Revoke named for it", (await ownRow.getByText(P.thisDevice, { exact: true }).count()) === 1 && (await otherRow.getByText(P.thisDevice, { exact: true }).count()) === 0 && (await revokeButton.count()) === 1 && (await pushRegion.getByText(P.on, { exact: true }).isVisible()));
      check("the reload asked for no permission and registered no further device", permissionRequests === 1 && (await devicesOnHub()).length === 2, { permissionRequests });
      await pushScreen("notifications-two-devices");
      await ui.click(revokeButton, P.revoke);
      await until(() => pushAnnouncer.textContent(), (text) => text === phrase(P.revokedNotice, { name: otherName }), 20000, "the page says the other device was revoked");
      await until(() => otherRow.count(), (count) => count === 0, 20000, "the row of the revoked device is gone");
      const afterRevoke = await devicesOnHub();
      check("Revoke removed the other device from the Hub and kept this one, in the Hub and in the browser", afterRevoke.length === 1 && afterRevoke[0].id === device.id && (await browserSubscription())?.digest === held.digest, afterRevoke.length);

      await ui.click(disableButton, P.disable);
      await until(() => pushAnnouncer.textContent(), (text) => text === P.disabledNotice, 20000, "the page says notifications are off");
      check("Disable removed the device from the Hub", (await devicesOnHub()).length === 0, (await devicesOnHub()).length);
      check("Disable removed the subscription from the browser", (await browserSubscription()) === null);
      await enableButton.waitFor({ timeout: 20000 });
      check("the page is back in the off state with no device listed", (await pushRegion.getByText(P.off, { exact: true }).isVisible()) && (await pushRegion.getByText(P.empty, { exact: true }).isVisible()) && (await ownRow.count()) === 0);
      await pushScreen("notifications-off-again");
      await reloadNotifications();
      await enableButton.waitFor({ timeout: 20000 });
      check("after a reload the device is still off: nothing subscribed or registered it again", (await devicesOnHub()).length === 0 && (await browserSubscription()) === null && permissionRequests === 1, { permissionRequests });
    } else {
      check("Enable failed in the browser, not at the Hub", enabled.shown === P.enableBrowserFailed, enabled.shown);
      // The page shows a sentence, not the browser's error: the same call is made once more to read the error itself.
      const refusal = await view.evaluate(async (publicKey) => {
        const base64 = publicKey.replace(/-/g, "+").replace(/_/g, "/");
        const key = Uint8Array.from(window.atob(base64 + "=".repeat((4 - (base64.length % 4)) % 4)), (character) => character.charCodeAt(0));
        const registration = await window.navigator.serviceWorker.getRegistration();
        try {
          await (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })).unsubscribe();
          return "the second call succeeded";
        } catch (error) {
          return `${error.name}: ${error.message}`;
        }
      }, pushConfig.publicKey);
      notProven("a real push subscription, the device in the list, Revoke and Disable", `the browser could not subscribe with its push service: ${refusal}`);
      check("a failed Enable leaves the device off: Enable is offered again, the Hub lists nothing and the browser holds nothing", (await enableButton.isEnabled()) && (await devicesOnHub()).length === 0 && (await browserSubscription()) === null);
      await pushScreen("notifications-enable-failed");
    }

    // Step 21: push messages delivered to the installed worker by the browser itself, with no push service involved.
    begin(21);
    const registrations = [];
    browserCdp.on("ServiceWorker.workerRegistrationUpdated", (event) => registrations.push(...event.registrations));
    await browserCdp.send("ServiceWorker.enable");
    const registration = await until(() => registrations.findLast((entry) => entry.scopeURL === origin + "/" && !entry.isDeleted), Boolean, 15000, "the browser names the worker registration of the origin");
    const shownNotifications = () => view.evaluate(async () => (await (await window.navigator.serviceWorker.getRegistration()).getNotifications()).map((notification) => ({ title: notification.title, body: notification.body, tag: notification.tag, renotify: notification.renotify, data: notification.data, icon: notification.icon })));
    const closeNotifications = async () => {
      await view.evaluate(async () => { for (const notification of await (await window.navigator.serviceWorker.getRegistration()).getNotifications()) notification.close(); });
      await until(shownNotifications, (list) => list.length === 0, 10000, "no notification is shown");
    };
    /** Delivers one push message and resolves with every notification the worker shows for it. */
    const deliver = async (data) => {
      await closeNotifications();
      await browserCdp.send("ServiceWorker.deliverPushMessage", { origin, registrationId: registration.registrationId, data });
      await until(shownNotifications, (list) => list.length > 0, 15000, "the worker showed a notification");
      // A second notification for the same message would come right after the first.
      await view.waitForTimeout(300);
      return shownNotifications();
    };
    check("the permission is granted, so the worker may show a notification", (await permissionNow()) === "granted", await permissionNow());
    cell.measured.push.notifications = [];
    const pushMessages = PUSH_MESSAGE_TYPES.map((type, index) => {
      const kind = index % 2 === 0 ? "shell" : "session";
      return { v: 1, type, kind, projectId: libraryFixture.projectId, id: `journey-${kind}-${index + 1}`, lang };
    });
    pushNeedles.push(...pushMessages.map((message) => message.id));
    for (const message of pushMessages) {
      const shown = await deliver(JSON.stringify(message));
      const [title, body] = WORKER_TEXTS[lang][message.type];
      const [first] = shown;
      cell.measured.push.notifications.push({ type: message.type, shown: shown.length, title: first.title, body: first.body, tag: first.tag });
      expect(`${message.type}: one notification with the title and body of the worker's table for ${lang}`, shown.length === 1 && first.title === title && first.body === body, { shown: shown.length, title: first.title, body: first.body });
      expect(`${message.type}: the tag names the type, the kind and the session, and the icon is the application's`, first.tag === `${message.type}:${message.kind}:${message.id}` && first.icon === origin + "/icon-192.png", { tag: first.tag, icon: first.icon && new URL(first.icon).pathname });
      expect(`${message.type}: a repeat with the same tag alerts again (renotify)`, first.renotify === true, first.renotify);
      expect(`${message.type}: the click target is the one the contract gives`, first.data === pushClickTarget(message), first.data);
      expect(`${message.type}: neither the title nor the body holds an identifier of the message`, [message.projectId, message.id].every((identifier) => !(first.title + first.body).includes(identifier)));
    }
    expect("the four types show four different titles and four different bodies", new Set(cell.measured.push.notifications.map((entry) => entry.title)).size === 4 && new Set(cell.measured.push.notifications.map((entry) => entry.body)).size === 4);
    const malformed = [
      ["a message that is not JSON", "not json {", "en"],
      ["a message with a path-like session id", JSON.stringify({ ...pushMessages[0], id: "../journey" }), lang],
    ];
    for (const [label, data, language] of malformed) {
      const shown = await deliver(data);
      const [title, body] = WORKER_TEXTS[language].generic;
      const [first] = shown;
      cell.measured.push.notifications.push({ type: label, shown: shown.length, title: first.title, body: first.body, tag: first.tag });
      expect(`${label} shows one generic notification that opens the root`, shown.length === 1 && first.title === title && first.body === body && first.tag === "keryx-hub:generic" && first.data === "/", first);
    }
    await closeNotifications();

    // Step 22: the click, then presence. A click on a system notification is outside what a script can reach.
    begin(22);
    const clickMessage = { v: 1, type: "question-waiting", kind: "shell", projectId: libraryFixture.projectId, id: "journey-shell-click", lang };
    pushNeedles.push(clickMessage.id);
    const clickTarget = pushClickTarget(clickMessage);
    const [toClick] = await deliver(JSON.stringify(clickMessage));
    const reportsBeforeLiveView = presence.personal.length;
    expect("through the library and the notifications page, the per-person page reported no presence", reportsBeforeLiveView === 0, presence.personal.slice(0, 3));
    expect("the page of the shared sign-in reported no presence, with a session open for minutes", presence.shared.length === 0, presence.shared.length);
    const installedWorker = libraryContext.serviceWorkers().find((entry) => entry.url() === origin + "/sw.js");
    let landed = false;
    if (installedWorker) {
      const dispatched = await installedWorker.evaluate(async (tag) => {
        const [notification] = await globalThis.registration.getNotifications({ tag });
        if (!notification) return { found: false };
        const event = new globalThis.NotificationEvent("notificationclick", { notification });
        // The browser refuses waitUntil on an event a script made, so the handler's promise is kept here instead.
        const waited = [];
        event.waitUntil = (promise) => { waited.push(promise); };
        globalThis.dispatchEvent(event);
        const [outcome] = await Promise.allSettled(waited);
        return { found: true, trusted: event.isTrusted, handled: waited.length, outcome: outcome?.status ?? null, reason: outcome?.status === "rejected" ? String(outcome.reason).slice(0, 200) : null };
      }, toClick.tag);
      cell.measured.push.click = dispatched;
      landed = await until(() => view.url(), (url) => url === origin + clickTarget, 15000, "the page went to the click target").then(() => true, () => false);
      expect("a notificationclick made by a script in the worker is handled once and the open page ends at the click target", dispatched.found && dispatched.handled === 1 && landed, { ...dispatched, landed });
      expect("the clicked notification is closed", (await shownNotifications().catch(() => [{ tag: toClick.tag }])).every((notification) => notification.tag !== toClick.tag));
      notProven("a real click on a system notification", `no automation interface dispatches a trusted notificationclick, so the event was made by a script in the worker (isTrusted ${dispatched.trusted}); the handler closed the notification and navigated the open page, and its promise ended ${dispatched.outcome}${dispatched.reason ? ` (${dispatched.reason})` : ""}: focusing a window and opening a new one need a real click and are covered by src/hub/push/service-worker.test.ts only`);
    } else {
      notProven("the click on a notification", "the browser library holds no handle of the service worker to dispatch an event in; covered by src/hub/push/service-worker.test.ts only");
    }
    if (!landed) await view.goto(origin + clickTarget);
    // The target is the view of a live shell. The fixture has no machine, so the shell is not there, and the view
    // that would show it is still the open view: it is what reports presence.
    const firstReport = await until(() => presence.personal[reportsBeforeLiveView], Boolean, 15000, "the live shell view reported presence");
    expect("the open live shell view reports presence for its project and shell", JSON.stringify(JSON.parse(firstReport.body)) === JSON.stringify({ projectId: clickMessage.projectId, kind: "shell", id: clickMessage.id }));
    await view.waitForTimeout(500);
    expect("the Hub accepted the presence report", cell.refusals.every((refusal) => refusal.path !== pushPresencePath()), cell.refusals.filter((refusal) => refusal.path === pushPresencePath()));
    await screen("notification-target-live-shell", { fullPage: false });
    await ui.click(view.getByRole("button", { name: L.chatBackToSessions }), L.chatBackToSessions);
    await until(() => new URL(view.url()).searchParams.get("shell"), (shell) => shell === null, 15000, "the live shell view closed");
    const reportsWhenLeft = presence.personal.length;
    await view.waitForTimeout(PRESENCE_INTERVAL_MS + 2000);
    cell.measured.push.presence = { beforeLiveView: reportsBeforeLiveView, whileOpen: reportsWhenLeft - reportsBeforeLiveView, afterLeaving: presence.personal.length - reportsWhenLeft, waitedAfterLeaving: PRESENCE_INTERVAL_MS + 2000, sharedSignIn: presence.shared.length };
    expect(`after the live shell view closed, no presence is reported for longer than one interval (${PRESENCE_INTERVAL_MS / 1000} s)`, presence.personal.length === reportsWhenLeft, cell.measured.push.presence);
    notProven("presence stops while the page is hidden", `the headless browser keeps every page visible (document.visibilityState is ${await view.evaluate(() => document.visibilityState)}; another tab in front or a minimised window does not change it); covered by tests/push-presence.case.tsx only`);
    notProven("presence from the view of a Hub-started session under a per-person sign-in", "neither fixture has a per-person sign-in together with a machine; covered by tests/push-presence.case.tsx only");

    // Step 23: what the browser keeps after the push steps.
    begin(23);
    await openNotifications();
    await enableButton.waitFor({ timeout: 20000 });
    const servedByLibrary = await view.evaluate(async () => (await window.fetch("/sw.js", { cache: "no-store" })).text());
    const libraryShell = Object.fromEntries(JSON.parse(/^const SHELL = (\[.*\]);$/m.exec(servedByLibrary)[1]));
    const pushCaches = await readCaches([...pushNeedles, ...libraryTexts], view);
    check("one cache holds exactly the paths of the shell list", new Set(pushCaches.map((entry) => entry.cache)).size === 1 && pushCaches.length === Object.keys(libraryShell).length && pushCaches.every((entry) => entry.origin && Object.hasOwn(libraryShell, entry.path)), { entries: pushCaches.length, shell: Object.keys(libraryShell).length });
    check("every cached body has the content digest the worker script names for its path", pushCaches.every((entry) => entry.digest === libraryShell[entry.path]), pushCaches.filter((entry) => entry.digest !== libraryShell[entry.path]).map((entry) => entry.path));
    check("no cache entry is under /hub/", pushCaches.every((entry) => !entry.path.startsWith("/hub/")));
    check("no cached body holds a subscription endpoint or key, a device name, an identifier of a push message or session text", pushCaches.every((entry) => entry.found === 0), pushCaches.filter((entry) => entry.found).map((entry) => entry.path));
    const pushStores = await view.evaluate(async (texts) => {
      const dump = (storage) => Object.keys(storage).map((key) => key + "\n" + storage.getItem(key)).join("\n");
      const kept = dump(window.localStorage) + "\n" + dump(window.sessionStorage);
      return { localKeys: Object.keys(window.localStorage), sessionKeys: Object.keys(window.sessionStorage), found: texts.filter((text) => kept.includes(text)).length, databases: (await window.indexedDB.databases()).map((database) => database.name) };
    }, pushNeedles);
    check("localStorage and sessionStorage hold nothing of a subscription, a device or a push message", pushStores.found === 0 && [...pushStores.localKeys, ...pushStores.sessionKeys].every((key) => !/push|subscri|notif|device/i.test(key)), { localKeys: pushStores.localKeys, sessionKeys: pushStores.sessionKeys });
    check("the page opened no IndexedDB database", pushStores.databases.length === 0, pushStores.databases);
    await closeNotifications();
    check("at the end no device is registered, the browser holds no subscription and no notification is shown", (await devicesOnHub()).length === 0 && (await browserSubscription()) === null && (await shownNotifications()).length === 0);
    cell.measured.push.stores = { cacheEntries: pushCaches.length, needles: pushNeedles.length, localKeys: pushStores.localKeys, sessionKeys: pushStores.sessionKeys, databases: pushStores.databases };
    cell.measured.push.permissionRequests = permissionRequests;
    await browserCdp.detach();
    current.status = current.assertions.every((a) => a.ok) ? "passed" : "failed";
  } catch (error) {
    current.status = "failed";
    current.error = String(error instanceof Error ? error.message : error).slice(0, 1200);
    if (!(error instanceof StepFailure)) current.assertions.push({ name: "the step ran to its end", ok: false, detail: current.error });
    try {
      mkdirSync(shotsDir, { recursive: true });
      const file = path.join(shotsDir, `${id}-step${String(current.step).padStart(2, "0")}-FAILED.png`);
      if (activePage) {
        // Of the library only what the screen showed: a long transcript is too tall for one picture.
        await activePage.screenshot({ path: file, fullPage: !libraryContext });
        current.screenshots.push(file);
      }
    } catch {
      /* The page is gone; the error above is the evidence. */
    }
  } finally {
    // Each on its own: a browser that fails to close must not leave the fixture running or the profile, which holds
    // the session cookie, on disk.
    cell.notReleased = await releaseEach([
      ["the browser context", () => withinMs(context?.close(), CLOSE_MS, "closing the browser context")],
      ["the fixture", async () => { await fixture?.stop(); }],
      ["the browser profile", () => { if (profileDir) rmSync(profileDir, { recursive: true, force: true }); }],
      ["the library browser context", () => withinMs(libraryContext?.close(), CLOSE_MS, "closing the library browser context")],
      ["the library fixture", async () => { await libraryFixture?.stop(); }],
      ["the library browser profile", () => { if (libraryProfileDir) rmSync(libraryProfileDir, { recursive: true, force: true }); }],
    ]);
    for (const line of cell.notReleased) console.error(`[${id}] ${line}`);
    cell.endedAt = new Date().toISOString();
  }
  for (const step of cell.steps) if (step.status === "not-run") step.error = "not reached: an earlier step failed";
  cell.passed = cell.steps.every((step) => step.status === "passed") && cell.notReleased.length === 0;
  return cell;
}

const run = { startedAt: new Date().toISOString(), cells: [] };
for (const id of cellIds) {
  const cell = await runCell(id);
  run.cells.push(cell);
  console.log(JSON.stringify({
    cell: id,
    passed: cell.passed,
    steps: cell.steps.map((step) => [step.step, step.status, ...(step.status === "passed" ? [] : [step.error ?? step.assertions.filter((a) => !a.ok).map((a) => a.name).join("; ")])]),
    smallestTarget: cell.smallestTarget,
    measured: cell.measured,
    notProven: cell.notProven,
    cacheEntries: cell.cacheEntries ?? null,
    notReleased: cell.notReleased,
  }));
}
run.endedAt = new Date().toISOString();
mkdirSync(outDir, { recursive: true });
const evidence = path.join(outDir, "mobile-pwa-evidence.json");
writeFileSync(evidence, JSON.stringify(run, null, 1) + "\n");
console.log(JSON.stringify({ wrote: evidence, shots: shotsDir, cells: run.cells.length }));
process.exit(run.cells.every((cell) => cell.passed) ? 0 : 1);
