// `/resume` and the session switcher of the full-screen shell with the "From Hub" group, from the command to
// the session to open (hub-session-sync specification 5.4.2; flow 534 AC9).
//
// The flow runs on the real shell chrome and the real Session Switcher modal, wired the way the shell wires
// them, against the real Hub application in this process. The stand-ins are named where they are used: a Hub
// that never answers, and a switcher that answers with a Hub row at once.
//
// No test here reads a clock. Every bound a wait has (the picker's wait for the list, a request's timeout) is a
// signal that never fires, so a wait that ends was ended by what the test did; a wait the code should have ended
// and did not leaves the test unsettled, and the runner's own limit turns it red. Order is set by gates the test
// opens. A wait for the screen is the renderer's own frame promise.

import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { commandsForMode } from "../commands/agent-commands";
import { origin } from "../hub/session-sync/hub-harness.test-support";
import { SESSION_SCHEMA_VERSION, listSessions, type SessionSummary } from "../session/store";
import type { HubSyncFetch } from "../session/sync/hub-client";
import { HUB_PICKER_WAIT_MS, type HubPickerCheckout, type HubPickerGroup } from "../session/sync/hub-picker";
import { syncWorld, turns, workspace, type SyncWorld, type Workspace } from "../session/sync/sender.test-support";
import { ensureInstallationId } from "../session/sync/state";
import { uploadSession } from "../session/sync/uploader";
import { mergeHubPickerOptions } from "./hub-session-picker";
import { RESTORING_FROM_HUB_NOTICE, chooseSessionWithHub, type ChooseSessionWithHubInput } from "./hub-session-switch";
import { SessionSwitchOwner } from "./session-switch";
import { createShellChrome, type ShellChrome } from "./shell-chrome";
import { pickSessionInTui } from "./tui-shell";

async function loadOpenTui(): Promise<{ core: typeof import("@opentui/core"); testing: typeof import("@opentui/core/testing") } | undefined> {
  try {
    return { core: await import("@opentui/core"), testing: await import("@opentui/core/testing") };
  } catch {
    return undefined;
  }
}
const OTUI = await loadOpenTui();

let w: SyncWorld;
const workspaces: Workspace[] = [];
const closers: (() => void)[] = [];

beforeAll(async () => {
  w = await syncWorld("hub-session-switch-");
});
afterAll(() => w?.h.close());
afterEach(() => {
  for (const close of closers.splice(0)) close();
  for (const ws of workspaces.splice(0)) ws.cleanup();
});

function installation(): Workspace {
  const ws = workspace("keryx-hub-session-switch-");
  workspaces.push(ws);
  return ws;
}

const direct: HubSyncFetch = (input, init) => w.h.app.fetch(new Request(input, init));

/** Something the test waits for, and the call that lets it through. */
function gate(): { opened: Promise<void>; open: () => void } {
  let open = (): void => {};
  const opened = new Promise<void>((resolve) => { open = resolve; });
  return { opened, open };
}

/** A bound that never ends a wait: what ends a wait in these tests is the stop or the answer, never a timer. */
const never = (): AbortSignal => new AbortController().signal;

/** The one request a picker lists with carries the page size; a restore's requests do not. */
const isListing = (input: Parameters<HubSyncFetch>[0]): boolean => String(input).includes("limit=");

/**
 * A Hub that never answers: a request ends only when its own signal does, the way a cancelled fetch fails.
 * `listAsked` and `restoreAsked` open when the first request of each kind is with the Hub; `listSignals` holds the
 * signal each listing request was sent with.
 */
function silentHub(): { fetch: HubSyncFetch; listAsked: Promise<void>; restoreAsked: Promise<void>; listSignals: AbortSignal[] } {
  const list = gate();
  const restore = gate();
  const listSignals: AbortSignal[] = [];
  const fetch: HubSyncFetch = (input, init) => new Promise<Response>((_resolve, reject) => {
    (isListing(input) ? list : restore).open();
    const signal = init?.signal ?? undefined;
    if (isListing(input) && signal !== undefined) listSignals.push(signal);
    if (signal?.aborted === true) reject(signal.reason);
    else signal?.addEventListener("abort", () => { reject(signal.reason); }, { once: true });
  });
  return { fetch, listAsked: list.opened, restoreAsked: restore.opened, listSignals };
}

function checkoutOf(ws: Workspace, overrides: Partial<HubPickerCheckout> = {}): HubPickerCheckout {
  return { cwd: ws.cwd, dataDir: ws.dataDir, resolveBinding: async () => w.binding("manual"), env: w.env(), fetch: direct, timeoutSignal: never, ...overrides };
}

const summary = (id: string, title: string): SessionSummary => ({
  id, title, projectPath: "/work/repo", projectKey: "fixture-project-key", createdAt: "2026-12-08T10:00:00.000Z", updatedAt: "2026-12-08T11:00:00.000Z",
  messageCount: 2, archiveMessageCount: 2, compactCount: 0, schemaVersion: SESSION_SCHEMA_VERSION,
});
const LOCAL = [summary("sess-local-11111111", "Local parser work")];

/** The value the switcher answers with for a Hub row. */
const hubRowValue = (hubSessionId: string): string => {
  const group: HubPickerGroup = { kind: "rows", rows: [{ hubSessionId, title: "Stored", detail: "", label: "Stored" }], truncated: false };
  return mergeHubPickerOptions([], group)[1]?.value ?? "";
};

interface Recorded {
  notes: string[];
  focused: number;
}

/** The parts of the flow's input a test does not care about, recording what the flow printed and focused. */
function recording(overrides: Pick<ChooseSessionWithHubInput, "checkout" | "localCount" | "openSwitcher"> & Partial<ChooseSessionWithHubInput>): { input: ChooseSessionWithHubInput; seen: Recorded } {
  const seen: Recorded = { notes: [], focused: 0 };
  return {
    seen,
    input: {
      guard: (run) => run(),
      askRepositoryMismatch: async () => false,
      focusComposer: () => { seen.focused += 1; },
      notify: (text) => { seen.notes.push(text); },
      ...overrides,
    },
  };
}

describe("the wait for the Hub's list", () => {
  test("ends at the bound passed in, asked for the picker's own length, and the switcher is told the Hub did not answer", async () => {
    const hub = silentHub();
    const bound = new AbortController();
    const boundsAsked: number[] = [];
    let list: Promise<HubPickerGroup> | undefined;
    const { input } = recording({
      checkout: checkoutOf(installation(), { fetch: hub.fetch }),
      localCount: 1,
      waitSignal: (milliseconds) => {
        boundsAsked.push(milliseconds);
        return bound.signal;
      },
      // The stand-in for the switcher: closed by the person once the group is in.
      openSwitcher: async (group) => {
        list = group;
        await group;
        return undefined;
      },
    });

    const choosing = chooseSessionWithHub(input);
    await hub.listAsked;
    expect(boundsAsked).toEqual([HUB_PICKER_WAIT_MS]);
    bound.abort();

    expect(await choosing).toBeUndefined();
    expect(await list).toMatchObject({ kind: "unavailable", reason: "no-answer" });
  });

  test("a switcher closed before the Hub answered ends the request, whether a local row or Esc closed it", async () => {
    for (const closedWith of ["sess-local-11111111", undefined]) {
      const hub = silentHub();
      // The switch itself is never stopped and no bound fires: only the closed switcher can end the request.
      const { input } = recording({
        checkout: checkoutOf(installation(), { fetch: hub.fetch }),
        localCount: 1,
        waitSignal: never,
        openSwitcher: async () => {
          await hub.listAsked;
          expect(hub.listSignals.map((signal) => signal.aborted)).toEqual([false]);
          return closedWith;
        },
      });

      expect(await chooseSessionWithHub({ ...input, signal: new AbortController().signal })).toBe(closedWith);
      expect(hub.listSignals.map((signal) => signal.aborted)).toEqual([true]);
    }
  });

  test("a switcher that closes before the Hub's list arrived prints no notice, even with no local session", async () => {
    const hub = silentHub();
    const { input, seen } = recording({
      checkout: checkoutOf(installation(), { fetch: hub.fetch }),
      localCount: 0,
      waitSignal: never,
      // The stand-in for the switcher: closed by the person while the list is still awaited.
      openSwitcher: async () => {
        await hub.listAsked;
        return undefined;
      },
    });

    expect(await chooseSessionWithHub(input)).toBeUndefined();
    expect(seen.notes).toEqual([]);
  });
});

describe("a stopped switch", () => {
  test("ends the wait for the Hub's list at the stop, not at a bound, and nothing is printed or focused afterwards", async () => {
    const owner = new SessionSwitchOwner();
    const hub = silentHub();
    let closeSwitcher = (): void => {};
    let list: Promise<HubPickerGroup> | undefined;
    const { input, seen } = recording({
      checkout: checkoutOf(installation(), { fetch: hub.fetch }),
      localCount: 1,
      waitSignal: never,
      // The stand-in for the switcher: open until its signal aborts, as the real modal is.
      openSwitcher: (group) => {
        list = group;
        return new Promise<string | undefined>((resolve) => { closeSwitcher = () => { resolve(undefined); }; });
      },
    });
    const answers: (string | undefined)[] = [];
    const run = owner.run(async (signal) => {
      signal.addEventListener("abort", () => { closeSwitcher(); }, { once: true });
      answers.push(await chooseSessionWithHub({ ...input, signal }));
    });
    // The request is with a Hub that never answers, under a wait and a request bound that never end.
    await hub.listAsked;

    await owner.stop();
    await run;

    // Only the stop could have ended the wait, and the group says it did.
    expect(await list).toMatchObject({ kind: "unavailable", reason: "cancelled" });
    expect(answers).toEqual([undefined]);
    expect(seen).toEqual({ notes: [], focused: 0 });
  });

  test("ends a restore that waits for the Hub at the stop; the outcome is not printed and nothing is kept", async () => {
    const reader = installation();
    const owner = new SessionSwitchOwner();
    const hub = silentHub();
    const { input, seen } = recording({
      checkout: checkoutOf(reader, { fetch: hub.fetch }),
      localCount: 0,
      waitSignal: never,
      // The stand-in for the switcher: a Hub row is chosen at once.
      openSwitcher: async () => hubRowValue("any-hub-session"),
    });
    const answers: (string | undefined)[] = [];
    const run = owner.run(async (signal) => { answers.push(await chooseSessionWithHub({ ...input, signal })); });
    // The restore's request is with a Hub that never answers, under a request bound that never ends.
    await hub.restoreAsked;
    expect(seen).toEqual({ notes: [RESTORING_FROM_HUB_NOTICE], focused: 1 });

    await owner.stop();
    // Settles only because the stop ended the restore.
    await run;

    expect(answers).toEqual([undefined]);
    expect(seen).toEqual({ notes: [RESTORING_FROM_HUB_NOTICE], focused: 1 });
    expect(listSessions(reader.cwd, reader.dataDir)).toEqual([]);
  });
});

describe.skipIf(OTUI === undefined)("on the real shell chrome and Session Switcher", () => {
  async function mount(): Promise<{ setup: Awaited<ReturnType<NonNullable<typeof OTUI>["testing"]["createTestRenderer"]>>; chrome: ShellChrome; submitted: string[] }> {
    if (OTUI === undefined) throw new Error("unreachable: the block is skipped without the terminal UI library");
    const setup = await OTUI.testing.createTestRenderer({ width: 120, height: 40 });
    const chrome = await createShellChrome(OTUI.core, setup.renderer, { title: "keryx", status: "s/m", footerHint: "/ commands", placeholder: "ask", commands: commandsForMode("agent") });
    closers.push(() => { chrome.destroy(); setup.renderer.destroy(); });
    const submitted: string[] = [];
    chrome.onSubmit((line) => { submitted.push(line); });
    chrome.input.focus();
    await setup.flush();
    return { setup, chrome, submitted };
  }

  /** The flow's input wired as the shell wires it: the switcher under the overlay guard, the guard itself, the composer. */
  function wired(chrome: ShellChrome, sessions: SessionSummary[], checkout: HubPickerCheckout, signal?: AbortSignal): { input: ChooseSessionWithHubInput; seen: Recorded } {
    if (OTUI === undefined) throw new Error("unreachable: the block is skipped without the terminal UI library");
    const { core } = OTUI;
    return recording({
      checkout,
      localCount: sessions.length,
      waitSignal: never,
      ...(signal !== undefined ? { signal } : {}),
      openSwitcher: (hub) => chrome.withOverlay(() => pickSessionInTui(core, chrome, sessions, undefined, signal, hub)),
      guard: chrome.withOverlay,
    });
  }

  /** Waits on the renderer's own frame promise until the screen holds `text`; the runner's limit ends a wait that never does. */
  async function shows(setup: { waitForFrame: (predicate: (frame: string) => boolean) => Promise<string> }, text: string): Promise<string> {
    return setup.waitForFrame((frame) => frame.includes(text));
  }

  test("the switcher is open in the same turn as the command, with the local rows and the Hub's list loading; a line typed meanwhile is not sent", async () => {
    const h = await mount();
    const stop = new AbortController();
    const { input, seen } = wired(h.chrome, LOCAL, checkoutOf(installation(), { fetch: silentHub().fetch }), stop.signal);

    const choosing = chooseSessionWithHub(input);
    // Before anything was awaited: the composer's submit is already held back.
    expect(h.chrome.overlayActive()).toBe(true);
    await h.setup.flush();
    const frame = h.setup.captureCharFrame();
    expect(frame).toContain("Session Switcher");
    expect(frame).toContain("Local parser work");
    expect(frame).toContain("loading the sessions on the Hub");

    await h.setup.mockInput.pressKeys([..."hello"]);
    await h.setup.flush();
    h.setup.mockInput.pressEnter();
    await h.setup.flush();

    expect(h.submitted).toEqual([]);
    // The typed text filtered the list to nothing; the Hub may still bring a match, so Enter closed nothing.
    expect(h.chrome.overlayActive()).toBe(true);
    expect(h.setup.captureCharFrame()).toContain("loading the sessions on the Hub");

    h.setup.mockInput.pressEscape();
    await h.setup.flush();
    expect(await choosing).toBeUndefined();
    expect(h.submitted).toEqual([]);
    expect(seen.notes).toEqual([]);
    stop.abort();
  });

  test("a local row is opened while the Hub does not answer", async () => {
    const h = await mount();
    const stop = new AbortController();
    const { input, seen } = wired(h.chrome, LOCAL, checkoutOf(installation(), { fetch: silentHub().fetch }), stop.signal);

    const choosing = chooseSessionWithHub(input);
    await h.setup.flush();
    h.setup.mockInput.pressEnter();
    await h.setup.flush();

    expect(await choosing).toBe("sess-local-11111111");
    expect(seen).toEqual({ notes: [], focused: 1 });
    stop.abort();
  });

  test("a stopped switch closes the switcher at the stop and leaves the screen alone", async () => {
    const h = await mount();
    const owner = new SessionSwitchOwner();
    let seen: Recorded = { notes: [], focused: 0 };
    const answers: (string | undefined)[] = [];
    const run = owner.run(async (signal) => {
      const flow = wired(h.chrome, LOCAL, checkoutOf(installation(), { fetch: silentHub().fetch }), signal);
      seen = flow.seen;
      answers.push(await chooseSessionWithHub(flow.input));
    });
    await shows(h.setup, "loading the sessions on the Hub");

    await owner.stop();
    // The Hub never answers and no bound ends the wait: the switch settles only because the stop closed the switcher.
    await run;

    expect(answers).toEqual([undefined]);
    await h.setup.flush();
    expect(h.chrome.overlayActive()).toBe(false);
    expect(seen).toEqual({ notes: [], focused: 0 });
  });

  test("no local session and a Hub that answers with nothing to choose while a filter is typed: the switcher stays, and no key typed after the answer reaches the composer", async () => {
    const h = await mount();
    // The answer comes after the first keys, as from a Hub that takes a round trip to refuse: the test lets it through.
    const answer = gate();
    const { input, seen } = wired(h.chrome, [], checkoutOf(installation(), { resolveBinding: async () => { await answer.opened; return undefined; } }));

    const choosing = chooseSessionWithHub(input);
    let settled = false;
    void choosing.then(() => { settled = true; });
    await shows(h.setup, "loading the sessions on the Hub");
    await h.setup.mockInput.pressKeys([..."fix"]);
    answer.open();

    // The answer is in, and the switcher still owns the keyboard.
    const answered = await shows(h.setup, "not available:");
    expect(h.chrome.overlayActive()).toBe(true);
    expect(settled).toBe(false);
    expect(answered).toContain("Session Switcher");
    expect(answered).toContain("not available:");
    expect(answered).not.toContain("loading the sessions on the Hub");
    expect(seen.notes).toEqual([]);

    // The rest of the word goes into the filter, and Enter on a list with no match closes the switcher: the person's own close.
    await h.setup.mockInput.pressKeys([..." parser"]);
    await h.setup.flush();
    expect(h.setup.captureCharFrame()).toContain("filter: fix parser");
    h.setup.mockInput.pressEnter();
    await h.setup.flush();

    expect(await choosing).toBeUndefined();
    expect(h.submitted).toEqual([]);
    expect(h.chrome.input.value).toBe("");
    expect(seen.notes).toHaveLength(1);
    expect(seen.notes[0]).toContain("No saved sessions in this project.");
    expect(seen.notes[0]).toContain("From Hub: not available:");
    expect(h.chrome.overlayActive()).toBe(false);
  });

  test("no local session and a checkout that is not connected: the reason is on screen until Esc, and the transcript keeps it", async () => {
    const h = await mount();
    const { input, seen } = wired(h.chrome, [], checkoutOf(installation(), { resolveBinding: async () => undefined }));

    const choosing = chooseSessionWithHub(input);
    const frame = await shows(h.setup, "not available:");
    expect(frame).toContain("No saved sessions in this project.");
    expect(h.chrome.overlayActive()).toBe(true);
    expect(seen.notes).toEqual([]);

    h.setup.mockInput.pressEscape();
    await h.setup.flush();

    expect(await choosing).toBeUndefined();
    expect(seen.notes).toHaveLength(1);
    expect(seen.notes[0]).toContain("No saved sessions in this project.");
    expect(seen.notes[0]).toContain("From Hub: not available:");
    expect(h.chrome.overlayActive()).toBe(false);
  });

  test("a Hub row is restored as a new local session, with the composer's submit held back while it downloads", async () => {
    const writer = installation();
    const stored = writer.session({ title: "switch stored on the Hub" });
    stored.write(turns(4, "switch stored on the Hub"));
    const outcome = await uploadSession({
      sessionDir: stored.dir, dataDir: writer.dataDir, binding: { url: origin, projectId: w.projectId }, token: () => w.token.value,
      installationId: ensureInstallationId(writer.dataDir), machineLabel: "origin-machine", fetch: direct, now: () => new Date(w.h.now()),
    });
    if (outcome.kind !== "synced") throw new Error(`the upload did not complete: ${JSON.stringify(outcome)}`);

    const reader = installation();
    const h = await mount();
    const downloading = gate();
    const held = gate();
    // The listing goes straight through; the restore's first request is held until the test has typed.
    const fetch: HubSyncFetch = async (input, init) => {
      if (!isListing(input)) {
        downloading.open();
        await held.opened;
      }
      return direct(input, init);
    };
    const { input, seen } = wired(h.chrome, [], checkoutOf(reader, { fetch }));

    const choosing = chooseSessionWithHub(input);
    await shows(h.setup, "switch stored on the Hub");
    h.setup.mockInput.pressEnter();
    await downloading.opened;
    expect(seen.notes).toEqual([RESTORING_FROM_HUB_NOTICE]);

    // The switcher is closed and the session is downloading: a prompt typed now must not start a turn.
    expect(h.chrome.overlayActive()).toBe(true);
    await h.setup.mockInput.pressKeys([..."hello"]);
    await h.setup.flush();
    h.setup.mockInput.pressEnter();
    await h.setup.flush();
    expect(h.submitted).toEqual([]);

    held.open();
    const sessionId = await choosing;

    expect(listSessions(reader.cwd, reader.dataDir).map((session) => session.id)).toEqual([sessionId ?? ""]);
    expect(seen.notes[1]).toContain("Restored from the Hub as a new local session");
    expect(h.chrome.overlayActive()).toBe(false);
  });
});
