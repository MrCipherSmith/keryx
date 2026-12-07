/**
 * Real-browser test of the installable application and of the live remote-session views at phone width, against the
 * embedded web build and the deterministic two-process serve fixture. Not a Vitest case; run it with Bun:
 *
 *   KERYX_PLAYWRIGHT_CHANNEL=chrome bun --no-env-file apps/hub-web/tests/mobile-pwa.e2e.mjs [--cells=en-375,en-320,ru-375,en-desktop] [--out=<dir>] [--shots=<dir>]
 *
 * Cells are <language>-<size>: en or ru, and 320 (320x568, touch), 375 (375x812, touch) or desktop (1366x900); the
 * default is en-375. Each cell gets its own fixture and browser profile and runs the same ten steps; a control is
 * found by the words of the cell's language. Every step is checked against Hub records, files and processes of the
 * fixture machine, not only against the page. The script prints one JSON line per cell and exits non-zero when any
 * assertion fails.
 *
 * Evidence and screenshots go to --out / --shots; without --out a new temporary directory is made and its path is
 * printed. Nothing printed, and nothing in the evidence file or the screenshots, holds a token, a cookie or an
 * Authorization header. The session cookie exists only in the temporary browser profile of a cell, and that profile
 * is removed when the cell ends.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  TRIAL_REPLY,
  dictionaries,
  hubRecords,
  layoutProbe,
  loadBrowserLibrary,
  parseOptions,
  processesWith,
  releaseEach,
  signIn,
  startFixture,
  supervisedMarker,
  targetBox,
  trialTurn,
  until,
  viewports,
} from "./browser-support.mjs";

const MIN_TARGET = 44;
/** The least width at which the project name in the header still tells projects apart. */
const MIN_PROJECT_NAME = 60;
const PROFILE = "remote-restricted";
/** The navigation toggle is labelled in the component, not in a catalog (apps/hub-web/src/app/App.tsx). */
const OPEN_NAVIGATION = { en: "Open navigation", ru: "Открыть навигацию" };
/** A document long enough to scroll its reader on every viewport of this script. */
const LONG_DOCUMENT = {
  path: "wiki/reader-layout.md",
  title: "Reader layout document",
  content: "# Reader layout document\n\n" + Array.from({ length: 60 }, (_, n) => `Paragraph ${n + 1} of a document that is long enough to scroll its reader on a phone.`).join("\n\n") + "\n",
};
const options = parseOptions(process.argv.slice(2));
// A directory of this run alone: a fixed name in the shared temporary directory could be another user's, or a link.
const outDir = options.get("--out") ? path.resolve(options.get("--out")) : mkdtempSync(path.join(tmpdir(), "keryx-mobile-pwa-"));
const shotsDir = path.resolve(options.get("--shots") || path.join(outDir, "shots"));
const cellIds = (options.get("--cells") || "en-375").split(",").filter(Boolean);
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
];

class StepFailure extends Error {}

async function runCell(id) {
  const [lang, size] = id.split("-");
  const viewport = viewports[size];
  if (!Object.hasOwn(OPEN_NAVIGATION, lang) || !viewport) throw new Error(`unknown cell ${id}: expected <en|ru>-<320|375|desktop>, for example en-375`);
  const narrow = size !== "desktop";
  const { remote: L, common: C } = await dictionaries(lang);
  const cell = { cell: id, viewport, startedAt: new Date().toISOString(), steps: [], targets: [], smallestTarget: null, measured: {}, consoleErrors: [], refusals: [], notReleased: [] };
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

  // Acquired inside the try, one after another: whatever was acquired when a later step throws is released below.
  let fixture;
  let profileDir;
  let context;
  cell.browser = { version: null, channel: library.channel ?? null };
  try {
    fixture = await startFixture();
    profileDir = mkdtempSync(path.join(tmpdir(), "keryx-mobile-pwa-profile-"));
    // A persistent profile: the browser's installability check refuses a private (incognito) context outright.
    context = await library.chromium.launchPersistentContext(profileDir, {
      ...library.launchOptions,
      viewport,
      ...(narrow ? { isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : {}),
    });
    await signIn(context, fixture);
    // The interface language is the cell's precondition; the application reads it from its own preference key.
    await context.addInitScript((locale) => window.localStorage.setItem("keryx.hub.locale", locale), lang);
    const hub = hubRecords(context, fixture.origin);
    const [machine] = fixture.targets;
    const projectPath = `/hub/v2/projects/${fixture.projectId}`;
    const page = context.pages()[0] ?? (await context.newPage());
    page.on("pageerror", (error) => cell.consoleErrors.push(String(error).slice(0, 200)));
    page.on("console", (message) => {
      if (message.type() === "error") cell.consoleErrors.push(message.text().slice(0, 200));
    });
    const anonymous = (url) => new URL(url).pathname.replace(/[0-9a-f-]{36}|[0-9a-f]{64}/g, ":id");
    page.on("response", (response) => {
      if (response.status() >= 400) cell.refusals.push({ path: anonymous(response.url()), method: response.request().method(), status: response.status() });
    });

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
    const screen = async (name) => {
      const layout = await layoutProbe(page);
      expect(`${name}: the document does not scroll sideways`, layout.documentWidth <= viewport.width, { documentWidth: layout.documentWidth, viewport: viewport.width, innerWidth: layout.viewport });
      expect(`${name}: no control, label or heading leaves the viewport`, layout.outside.length === 0, layout.outside);
      expect(`${name}: no button text is clipped`, layout.clipped.length === 0, layout.clipped);
      mkdirSync(shotsDir, { recursive: true });
      const file = path.join(shotsDir, `${id}-step${String(current.step).padStart(2, "0")}-${name}.png`);
      await page.screenshot({ path: file, fullPage: true });
      // The full page shows every control; the second picture is what the screen shows at this moment.
      const seen = file.replace(/\.png$/, "-screen.png");
      await page.screenshot({ path: seen });
      current.screenshots.push(file, seen);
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
      const toggle = page.getByRole("button", { name: OPEN_NAVIGATION[lang], exact: true });
      if (narrow && (await toggle.getAttribute("aria-expanded")) !== "true") await ui.click(toggle, OPEN_NAVIGATION[lang]);
    };
    const goTo = async (label) => {
      await openMenu();
      await ui.click(sidebar.getByRole("navigation", { name: C.appName }).getByRole("button", { name: label, exact: true }), `navigation: ${label}`);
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
    const readCaches = () => page.evaluate(async (texts) => {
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
    }, needles);
    const checkCaches = async (when) => {
      const entries = await readCaches();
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
    current.status = current.assertions.every((a) => a.ok) ? "passed" : "failed";
  } catch (error) {
    current.status = "failed";
    current.error = String(error instanceof Error ? error.message : error).slice(0, 1200);
    if (!(error instanceof StepFailure)) current.assertions.push({ name: "the step ran to its end", ok: false, detail: current.error });
    try {
      mkdirSync(shotsDir, { recursive: true });
      const file = path.join(shotsDir, `${id}-step${String(current.step).padStart(2, "0")}-FAILED.png`);
      const page = context?.pages()[0];
      if (page) {
        await page.screenshot({ path: file, fullPage: true });
        current.screenshots.push(file);
      }
    } catch {
      /* The page is gone; the error above is the evidence. */
    }
  } finally {
    // Each on its own: a browser that fails to close must not leave the fixture running or the profile, which holds
    // the session cookie, on disk.
    cell.notReleased = await releaseEach([
      ["the browser context", async () => { await context?.close(); }],
      ["the fixture", async () => { await fixture?.stop(); }],
      ["the browser profile", () => { if (profileDir) rmSync(profileDir, { recursive: true, force: true }); }],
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
