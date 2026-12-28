import { afterAll, beforeAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Root } from "react-dom/client";
import { registerDom, unregisterDom } from "../test/dom";
import { MOD } from "../lib/prefs";
import type { View } from "./AppShell";
import type { ReviewsTabIndicator } from "../reviews/ReviewsView";

/** A child process renders the whole App. On a slow Intel CI machine that takes about 5 s, bun's default limit. */
const APP_FIXTURE_MS = 30_000;

let root: Root;
let host: HTMLElement;
let React: typeof import("react");
let AppShell: typeof import("./AppShell").AppShell;

beforeAll(async () => {
  registerDom();
  React = await import("react");
  AppShell = (await import("./AppShell")).AppShell;
  host = document.createElement("div");
  document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});

afterAll(async () => {
  await React.act(() => root.unmount());
  await unregisterDom();
});

test("the current project owns Sessions, Flows, Reviews and Metaproject while Settings stays global", async () => {
  function ProjectWindow() {
    const [cwd, switchProject] = React.useState("/dev/alpha");
    const [view, onView] = React.useState<View>("session");
    const noop = () => {};
    return (
      <AppShell cwd={cwd} projects={["/dev/alpha", "/dev/beta"]} view={view} onView={onView}
        onOpenSourceIssue={() => onView("flows")} title={view} status={{ tone: "ok", label: "Ready" }} flowsActive={2} activity="idle"
        recents={[]} live={[]} onRemoveProject={noop} onOpenFolder={noop} onSwitchProject={switchProject}
        onNewWindow={noop} onCloseProject={noop} onPalette={noop}>
        <span>{view}</span>
      </AppShell>
    );
  }
  await React.act(() => root.render(<ProjectWindow />));
  const left = host.querySelector(".titlebar-left")!;
  expect(left.querySelector(".project-switcher")?.nextElementSibling?.textContent).toBe("session");
  expect(left.querySelector(".titlebar-title")?.hasAttribute("data-tauri-drag-region")).toBe(true);
  const origin = host.querySelector<HTMLButtonElement>('.titlebar-right > button[aria-label="Open source issue"]')!;
  expect(left.contains(origin)).toBe(false);
  expect(origin.hasAttribute("data-tauri-drag-region")).toBe(false);
  // The button is offered on Sessions only: leaving Sessions removes it.
  await React.act(() => origin.click());
  expect(host.querySelector('main nav [aria-current="page"]')?.textContent).toContain("Flows");
  expect(host.querySelector('button[aria-label="Open source issue"]')).toBeNull();
  const status = host.querySelector('.titlebar-right > [role="status"]')!;
  expect(status.textContent).toBe("Ready");
  expect(status.previousElementSibling?.getAttribute("aria-label")).toBe("Commands and sessions");
  expect(status.nextElementSibling).toBeNull();
  const global = host.querySelector('nav[aria-label="Projects and settings"]')!;
  const project = () => host.querySelector("main nav")!;
  const button = (nav: Element, name: string) => Array.from(nav.querySelectorAll("button")).find((b) => b.textContent?.trim() === name)!;
  const click = (b: HTMLButtonElement) => React.act(() => b.click());

  expect(project().getAttribute("aria-label")).toBe("Project views for alpha");
  expect(project().querySelectorAll("button")).toHaveLength(4);
  const globalButtons = [...global.querySelectorAll("button")];
  // Pull requests and Issues are neither modules nor global destinations (they live in the GitHub side-panel group).
  for (const section of ["Metaproject", "Issues", "Pull requests", "Reviews", "Flows"]) {
    expect(globalButtons.some(b => b.getAttribute("aria-label") === section || b.textContent?.trim().startsWith(section))).toBe(false);
  }
  for (const section of ["Metaproject", "Reviews", "Flows", "Sessions"]) {
    const target = Array.from(project().querySelectorAll("button")).find((b) => b.textContent?.startsWith(section))!;
    await click(target);
    expect(target.getAttribute("aria-current")).toBe("page");
    expect(global.querySelector('[aria-label="alpha"]')!.classList.contains("is-active")).toBe(true);
  }
  await click(button(global, "Settings"));
  expect(project()).toBeNull();
  expect(button(global, "Settings").getAttribute("aria-current")).toBe("page");
  await click(global.querySelector<HTMLButtonElement>('[aria-label="alpha"]')!);
  expect(button(project(), "Sessions").getAttribute("aria-current")).toBe("page");
  await click(global.querySelector<HTMLButtonElement>('[aria-label="beta"]')!);
  expect(project().getAttribute("aria-label")).toBe("Project views for beta");
  expect(global.querySelector('[aria-label="beta"]')!.getAttribute("aria-current")).toBe("true");
});


test("AC1 the project menu is exactly Sessions, Flows, Reviews, Metaproject with ⌘1–⌘4 in that order; ⌘5 and ⌘6 open nothing", async () => {
  const { projectViewForKey } = await import("./AppShell");
  const noop = () => {};
  function Shell({ reviewsIndicator }: { reviewsIndicator: ReviewsTabIndicator }) {
    return <AppShell cwd="/dev/alpha" projects={["/dev/alpha"]} view="session" onView={noop} title="t" status={{ tone: "ok", label: "Ready" }}
      flowsActive={0} activity="idle" recents={[]} live={[]} onRemoveProject={noop} onOpenFolder={noop} onSwitchProject={noop}
      onNewWindow={noop} onCloseProject={noop} onPalette={noop} reviewsIndicator={reviewsIndicator}><span /></AppShell>;
  }
  await React.act(() => root.render(<Shell reviewsIndicator={null} />));
  const labels = ["Sessions", "Flows", "Reviews", "Metaproject"];
  const tabs = [...host.querySelectorAll<HTMLButtonElement>("main nav button")];
  expect(tabs.map(tab => tab.textContent)).toEqual(labels);
  expect(tabs.map(tab => tab.title)).toEqual(labels.map((label, i) => `${label} (${MOD}${i + 1})`));
  // ⌘4 is Metaproject; ⌘5 and ⌘6 (Issues and Metaproject before Stage 4) name no module, so the view stays.
  expect(["1", "2", "3", "4", "5", "6", "7", "0", "k"].map(projectViewForKey))
    .toEqual(["session", "flows", "reviews", "metaproject", undefined, undefined, undefined, undefined, undefined]);
  expect(host.querySelector(".reviews-tab-dot")).toBeNull();
  await React.act(() => root.render(<Shell reviewsIndicator="attention" />));
  const reviews = [...host.querySelectorAll<HTMLButtonElement>("main nav button")][2]!;
  expect(reviews.querySelector(".reviews-tab-dot")?.getAttribute("data-indicator")).toBe("attention");
  expect(reviews.textContent).toBe("Reviews, Review waiting on you");
  expect(reviews.title).toBe(`Reviews (${MOD}3) · Review waiting on you`);
  // The Reviews dot is the menu's only dot: the Pull requests indicator moved to the GitHub rail button.
  expect(host.querySelectorAll(".review-tab-dot")).toHaveLength(1);
});

test("the GitHub group takes the side panel's room only while the window gives it (GitHub connected)", async () => {
  const { getPrefs, setPrefs } = await import("../lib/prefs");
  const before = getPrefs().sidePanel;
  const noop = () => {};
  function Shell({ github }: { github?: { head: React.ReactNode; content: React.ReactNode } }) {
    return <AppShell cwd="/dev/alpha" projects={["/dev/alpha"]} view="session" onView={noop} title="t" status={{ tone: "ok", label: "Ready" }}
      flowsActive={0} activity="idle" recents={[]} live={[]} onRemoveProject={noop} onOpenFolder={noop} onSwitchProject={noop}
      onNewWindow={noop} onCloseProject={noop} onPalette={noop} github={github}><span /></AppShell>;
  }
  const width = Object.getOwnPropertyDescriptor(window, "innerWidth");
  const resize = (value: number) => React.act(() => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value });
    window.dispatchEvent(new Event("resize"));
  });
  try {
    await resize(1440);
    await React.act(() => setPrefs({ sidePanel: "github" }));
    // Not connected: the remembered group is kept, but nothing is drawn and the work area keeps the whole width.
    await React.act(() => root.render(<Shell />));
    expect(host.querySelector(".app-shell")?.classList.contains("with-side")).toBe(false);
    expect(host.querySelector(".side-panel")).toBeNull();
    expect(getPrefs().sidePanel).toBe("github");
    // Connected: the panel shows the group with the window's head and content.
    await React.act(() => root.render(<Shell github={{ head: <span>@ann</span>, content: <p>GitHub lists</p> }} />));
    expect(host.querySelector(".app-shell")?.classList.contains("with-side")).toBe(true);
    expect(host.querySelector(".side-panel .side-group-title")?.textContent).toBe("GitHub");
    expect(host.querySelector(".side-panel .side-group-meta")?.textContent).toBe("@ann");
    expect(host.querySelector(".side-panel .github-pane")?.textContent).toBe("GitHub lists");
    // No room for the chat's minimum width and the panel: the panel lies over the chat and takes no column.
    await resize(1024);
    expect(host.querySelector(".app-shell")?.className).toMatch(/\bside-over\b/);
    expect(host.querySelector(".app-shell")?.classList.contains("with-side")).toBe(false);
  } finally {
    if (width) Object.defineProperty(window, "innerWidth", width);
    await React.act(() => setPrefs({ sidePanel: before }));
  }
});

test("Assistant is a global rail destination: it opens outside the project menu and returns to it", async () => {
  function Window() {
    const [view, onView] = React.useState<View>("session");
    const noop = () => {};
    return (
      <AppShell cwd="/dev/alpha" projects={["/dev/alpha"]} view={view} onView={onView} title={view} status={{ tone: "ok", label: "Ready" }}
        flowsActive={0} activity="idle" recents={[]} live={[]} onRemoveProject={noop} onOpenFolder={noop} onSwitchProject={noop}
        onNewWindow={noop} onCloseProject={noop} onPalette={noop}>
        <span>{view}</span>
      </AppShell>
    );
  }
  await React.act(() => root.render(<Window />));
  const global = host.querySelector('nav[aria-label="Projects and settings"]')!;
  const assistant = Array.from(global.querySelectorAll("button")).find((b) => b.textContent?.trim() === "Assistant")!;
  expect(assistant).not.toBeUndefined();
  // AC9: the item shows the Keryx mark (BrandMark), not an icon of the set.
  expect(assistant.querySelector("img.rail-mark")).not.toBeNull();
  expect(assistant.querySelector("svg")).toBeNull();
  await React.act(() => assistant.click());
  expect(host.querySelector("main nav")).toBeNull();
  expect(assistant.getAttribute("aria-current")).toBe("page");
  await React.act(() => global.querySelector<HTMLButtonElement>('[aria-label="alpha"]')!.click());
  expect(host.querySelector("main nav")?.getAttribute("aria-label")).toBe("Project views for alpha");
});

test("a project switch leaves the Assistant view for Sessions and keeps every other view", async () => {
  const { leaveAssistant } = await import("./AppShell");
  expect(leaveAssistant("assistant")).toBe("session");
  for (const view of ["session", "flows", "reviews", "metaproject", "settings"] as const) expect(leaveAssistant(view)).toBe(view);
});

test("F-005: the rail's Assistant item says an approval waits or a turn runs while the chat is not on screen", async () => {
  const { railAttention } = await import("../assistant/useAssistantAttention");
  const noop = () => {};
  function Window({ view, attention }: { view: View; attention: "idle" | "busy" | "action" }) {
    return (
      <AppShell cwd="/dev/alpha" projects={["/dev/alpha"]} view={view} onView={noop} title={view} status={{ tone: "ok", label: "Ready" }}
        flowsActive={0} activity="idle" assistantAttention={attention} recents={[]} live={[]} onRemoveProject={noop} onOpenFolder={noop}
        onSwitchProject={noop} onNewWindow={noop} onCloseProject={noop} onPalette={noop}>
        <span>{view}</span>
      </AppShell>
    );
  }
  const assistant = () => Array.from(host.querySelectorAll('nav[aria-label="Projects and settings"] button'))
    .find((b) => b.textContent?.trim() === "Assistant")!;
  // A send to a project switched the window away from the chat, which waits for an approval.
  await React.act(() => root.render(<Window view="session" attention={railAttention({ pending: 1, turn: true })} />));
  expect(assistant().querySelector(".rail-dot-action")).not.toBeNull();
  expect(assistant().getAttribute("aria-label")).toBe("Assistant, an approval waits for you");
  await React.act(() => root.render(<Window view="session" attention={railAttention({ pending: 0, turn: true })} />));
  expect(assistant().querySelector(".rail-dot-busy")).not.toBeNull();
  // Nothing waits, or the chat is on screen here: no mark.
  await React.act(() => root.render(<Window view="session" attention={railAttention({ pending: 0, turn: false })} />));
  expect(assistant().querySelector(".rail-dot")).toBeNull();
  expect(assistant().hasAttribute("aria-label")).toBe(false);
  await React.act(() => root.render(<Window view="assistant" attention="action" />));
  expect(assistant().querySelector(".rail-dot")).toBeNull();
  expect(railAttention(null)).toBe("idle");
});

test("the project navigation can wrap to keep all its destinations in the visible pane", () => {
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  const rule = css.match(/^\.project-views\s*\{([^}]*)\}/m)?.[1];
  expect(rule).toMatch(/(?:^|;)\s*flex-wrap:\s*wrap\s*;/);
});

test("App preserves tab state and starts a background review from the originating session; AC16 a PR without Flow and review opens one bound session whose /review run shows on the card", () => {
  const fixture = fileURLToPath(new URL("../test/app-navigation.fixture.tsx", import.meta.url));
  execFileSync(process.execPath, ["--loader", ".png:file", fixture], { timeout: APP_FIXTURE_MS, stdio: "pipe" });
}, APP_FIXTURE_MS + 1_000);

test("AC9 Create Flow in the App: the bound session gets the flow prompt, the one new package is offered and linked only on Link, Dismiss, two packages and a coalesced press link none; one open per PR; AC12 an Issue card counts its bound session", () => {
  const fixture = fileURLToPath(new URL("../test/app-work-row.fixture.tsx", import.meta.url));
  execFileSync(process.execPath, [fixture], { timeout: APP_FIXTURE_MS, stdio: "pipe" });
}, APP_FIXTURE_MS + 1_000);

test("Fix findings in the App: the Reviews tab opens the PR's bound session (a new bound one when none exists) with the findings prompt, not sent, and the one new package is offered on the PR's work row and linked only on Link; on a PR with a Flow (bound session's flow flag or prUrl) the Flow's session gets a fix-round prompt", () => {
  const fixture = fileURLToPath(new URL("../test/app-fix-findings.fixture.tsx", import.meta.url));
  execFileSync(process.execPath, [fixture], { timeout: APP_FIXTURE_MS, stdio: "pipe" });
}, APP_FIXTURE_MS + 1_000);

test("AC10 a cold-loaded issue session admits every restored question on one coordinator turn", () => {
  const fixture = fileURLToPath(new URL("../test/issue-question-resume.fixture.tsx", import.meta.url));
  execFileSync(process.execPath, [fixture], { timeout: APP_FIXTURE_MS, stdio: "pipe" });
}, APP_FIXTURE_MS + 1_000);

test("an Issue Flow's pending permission survives navigation and gets a fresh request after restarting its SSH transport", () => {
  const fixture = fileURLToPath(new URL("../test/issue-permission-resume.fixture.tsx", import.meta.url));
  execFileSync(process.execPath, [fixture], { timeout: APP_FIXTURE_MS, stdio: "pipe" });
}, APP_FIXTURE_MS + 1_000);

test("Welcome opens the project picker and reopens a remote target in its own native project view", () => {
  const fixture = fileURLToPath(new URL("../test/ssh-project.fixture.tsx", import.meta.url));
  execFileSync(process.execPath, [fixture], { timeout: APP_FIXTURE_MS, stdio: "pipe" });
}, APP_FIXTURE_MS + 1_000);

test("AC3 a local project with no binding whose first gh read fails has no GitHub group, and Reviews renders its list, whose empty state names the failed read and offers Choose an account", () => {
  const fixture = fileURLToPath(new URL("../test/reviews-account-error.fixture.tsx", import.meta.url));
  execFileSync(process.execPath, [fixture], { timeout: APP_FIXTURE_MS, stdio: "pipe" });
}, APP_FIXTURE_MS + 1_000);
