import { afterAll, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import type { ReactNode } from "react";
import type { Root } from "react-dom/client";
import type { GitHubAccountState, GitHubReason } from "../github/gates";
import type { SshGitHubAccounts } from "../platform/githubAccounts";
import type { SshGitHubBrowsing } from "../project/GitHubSettings";
import { registerDom, unregisterDom } from "../test/dom";

// Spec §3.2 / AC3: what the Reviews module draws from the account read state and the review gate (§7.2).

let root: Root;
let host: HTMLElement;
let act: (fn: () => void | Promise<void>) => Promise<void>;
let gate: typeof import("./reviewsGate");
let githubGates: typeof import("../github/gates").githubGates;
let prefs: typeof import("../lib/prefs");

beforeAll(async () => {
  registerDom();
  const React = await import("react");
  act = React.act as unknown as typeof act;
  gate = await import("./reviewsGate");
  ({ githubGates } = await import("../github/gates"));
  prefs = await import("../lib/prefs");
  host = document.createElement("div");
  document.body.append(host);
  root = (await import("react-dom/client")).createRoot(host);
});
beforeEach(async () => {
  await act(() => root.render(null));
  localStorage.clear();
});
afterAll(async () => {
  await act(() => root.unmount());
  await unregisterDom();
});

const sshHost = (accounts: string[]): SshGitHubAccounts => ({
  host: "qa-host", identity: "ssh:qa-host:/srv/project", error: "", reload: () => {},
  list: { accounts: accounts.map(login => ({ login, active: false, state: "success" as const })) },
});

interface Shown {
  state: GitHubAccountState;
  reviewConnected?: boolean;
  reviewReason?: GitHubReason | null;
  ssh?: SshGitHubAccounts;
  login?: string | null;
}

let chosen = 0;
async function show({ state, reviewConnected = false, reviewReason = null, ssh, login = null }: Shown, legacy: ReactNode = <p>Legacy Reviews</p>) {
  chosen = 0;
  await act(() => root.render(
    <gate.ReviewsGate state={state} reviewConnected={reviewConnected} reviewReason={reviewReason} ssh={ssh}
      account={{ eligible: true, configured: true, login }} onChooseAccount={() => { chosen++; }} legacy={legacy}>
      <p>Reviews list</p>
    </gate.ReviewsGate>,
  ));
}
const buttons = () => [...host.querySelectorAll("button")].map(button => button.textContent?.trim());
const press = (label: string) => act(() => [...host.querySelectorAll("button")].find(button => button.textContent?.trim() === label)!.click());

describe("reviewsScreen (spec §3.2, §7.2)", () => {
  test("loading draws nothing, the first-read error keeps today's screen, and ready follows the review gate", () => {
    expect(gate.reviewsScreen("loading", false, null)).toEqual({ kind: "nothing" });
    // A loading read never reaches a reason: the gates are computed only once ready.
    expect(gate.reviewsScreen("loading", true, null)).toEqual({ kind: "nothing" });
    expect(gate.reviewsScreen("error", false, null)).toEqual({ kind: "legacy" });
    expect(gate.reviewsScreen("ready", true, null)).toEqual({ kind: "reviews" });
    for (const reason of ["no-repository", "skipped", "no-account", "ssh-host-unavailable"] as const) {
      expect(gate.reviewsScreen("ready", false, reason)).toEqual({ kind: "empty", reason });
    }
  });
});

describe("AC3: the Reviews screens", () => {
  test("no GitHub repository: the reason, and no account button", async () => {
    await show({ state: "ready", reviewReason: "no-repository" });
    expect(host.textContent).toContain("Reviews work on GitHub pull requests");
    expect(host.textContent).toContain("This project has no GitHub repository.");
    expect(buttons()).toEqual([]);
    expect(host.textContent).not.toContain("Reviews list");
  });

  test("an explicit skip and a local project without a binding or an active gh account: GitHub is not connected, Choose an account", async () => {
    for (const reason of ["skipped", "no-account"] as const) {
      await show({ state: "ready", reviewReason: reason });
      expect(host.querySelector("h3")?.textContent).toBe("GitHub is not connected");
      expect(buttons()).toEqual(["Choose an account"]);
      // R1-m1: the action is the EmptyState's action, as on the other "GitHub is not connected" screens, not body text.
      expect(host.querySelector(".empty-actions button")?.textContent).toBe("Choose an account");
      expect(host.querySelector(".empty-body")).toBeNull();
      await press("Choose an account");
      expect(chosen).toBe(1);
      expect(host.textContent).not.toContain("Reviews list");
    }
  });

  test("an SSH host whose account cannot be read: today's SSH screen, which leads to Project Settings", async () => {
    await show({ state: "ready", reviewReason: "ssh-host-unavailable", ssh: sshHost(["remote-reader"]), login: "remote-second" });
    expect(host.textContent).toContain("@remote-second is unavailable on qa-host");
    await press("Project Settings");
    expect(chosen).toBe(1);
    expect(host.textContent).not.toContain("Reviews list");
  });

  test("while the account is read, Reviews draws nothing, neither the list nor a reason", async () => {
    await show({ state: "loading" });
    expect(host.innerHTML).toBe("");
  });

  test("after the first read failed (the D7 case of owner decision 2026-12-13), Reviews renders as today, not blocked", async () => {
    // A local project with no binding whose `gh` account read failed: the layer is `error` with both gates closed.
    const d7 = githubGates({ state: "error", source: "project", project: { eligible: true, configured: false, login: null }, ghActive: false,
      reviewViewer: null, localGitHub: false });
    expect(d7).toEqual({ connected: false, reason: null, reviewConnected: false, reviewReason: null });
    await show({ state: "error", ...d7 }, <p>Legacy Reviews</p>);
    expect(host.textContent).toBe("Legacy Reviews");
    expect(host.textContent).not.toContain("GitHub is not connected");
  });

  test("connected for reviews: the Reviews list", async () => {
    await show({ state: "ready", reviewConnected: true });
    expect(host.textContent).toBe("Reviews list");
  });

  test("an SSH project reading through this computer works with the host account even without a local repository or login", async () => {
    const gates = githubGates({ state: "ready", source: "this-computer", project: null, ghActive: false, reviewViewer: "remote-reader", localGitHub: false });
    // The GitHub group is closed (no local read) while Reviews is open with the host account.
    expect(gates.connected).toBe(false);
    expect(gates.reason).toBe("ssh-browsing-unavailable");
    await show({ state: "ready", ...gates, ssh: sshHost(["remote-reader"]), login: "remote-reader" });
    expect(host.textContent).toBe("Reviews list");
  });
});

describe("R1-M4: why no pull request can be chosen while the Reviews list is drawn and GitHub is not connected", () => {
  let acted = 0;
  const onAction = () => { acted++; };
  const reason = (input: Omit<Parameters<typeof gate.pullRequestsUnavailable>[0], "onAction">) => gate.pullRequestsUnavailable({ ...input, onAction });

  test("(a) an SSH project reading through this computer with no account or repository there: the reason and Project Settings", () => {
    const gates = githubGates({ state: "ready", source: "this-computer", project: null, ghActive: false, reviewViewer: "remote-reader", localGitHub: false });
    // Reviews works (the list is drawn) while the GitHub group is absent.
    expect(gate.reviewsScreen("ready", gates.reviewConnected, gates.reviewReason)).toEqual({ kind: "reviews" });
    const shown = reason({ state: "ready", connected: gates.connected, reason: gates.reason, error: "" });
    expect(shown?.text).toBe("Pull requests are read through this computer, which has no GitHub account or repository for this project yet.");
    expect(shown?.actionLabel).toBe("Project Settings");
    acted = 0;
    shown!.onAction();
    expect(acted).toBe(1);
  });

  describe("(a) when this computer's read failed or its chosen account is unusable, the text names that failure", () => {
    const browsing = (over: Partial<SshGitHubBrowsing> = {}): SshGitHubBrowsing => ({
      accounts: [{ login: "mac", active: true, state: "success" }], accountError: "", repositories: ["org/repo"], repositoryError: "",
      preference: { source: "local" }, reload: () => {}, save: () => {}, onLocalIntegrations: () => {}, ...over,
    });
    const shown = (over: Partial<SshGitHubBrowsing>) => {
      // Reviews works with the host account while this computer gives the GitHub group no read.
      const gates = githubGates({ state: "ready", source: "this-computer", project: null, ghActive: false, reviewViewer: "remote-reader", localGitHub: false });
      const unavailable = reason({ state: "ready", connected: gates.connected, reason: gates.reason, error: "", browsing: browsing(over) });
      // Every case leads to Project Settings, which shows this computer's accounts and repository.
      expect(unavailable?.actionLabel).toBe("Project Settings");
      return unavailable?.text;
    };
    const none = "Pull requests are read through this computer, which has no GitHub account or repository for this project yet.";

    // F-007: a read's error is shown without the CLI's category prefix, as the GitHub panel shows it (displayReason).
    test("the first account-list read failed", () => {
      expect(shown({ accounts: null, accountError: "unavailable: Could not list accounts. Check that GitHub CLI supports multiple accounts." }))
        .toBe("GitHub could not be read through this computer: Could not list accounts. Check that GitHub CLI supports multiple accounts.");
    });

    test("the repository discovery failed and no repository is saved", () => {
      expect(shown({ repositories: null, repositoryError: "unavailable: python3 is not installed on qa-host" }))
        .toBe("GitHub could not be read through this computer: python3 is not installed on qa-host");
    });

    test("the chosen account needs a new sign-in, or its verification timed out", () => {
      expect(shown({ accounts: [{ login: "mac", active: true, state: "error" }] }))
        .toBe("GitHub could not be read through this computer: @mac needs to sign in again.");
      expect(shown({ accounts: [{ login: "mac", active: false, state: "success" }, { login: "work", active: true, state: "timeout" }], preference: { source: "local", login: "Work" } }))
        .toBe("GitHub could not be read through this computer: verifying @work timed out.");
    });

    test("a failure in a read nothing depends on is not named: a saved repository makes discovery unused, a login makes a list error moot", () => {
      expect(shown({ accounts: [], repositories: null, repositoryError: "unavailable: python3 is not installed on qa-host", preference: { source: "local", repository: "org/repo" } }))
        .toBe(none);
      expect(shown({ accountError: "gh: command not found", repositories: [] })).toBe(none);
    });

    test("genuinely none: no account or no repository on this computer keeps the plain sentence", () => {
      expect(shown({ accounts: [] })).toBe(none);
      expect(shown({ repositories: [] })).toBe(none);
      expect(shown({ preference: { source: "local", login: "gone" } })).toBe(none);
      // No browsing passed (a project that does not read through this computer) also keeps it.
      expect(reason({ state: "ready", connected: false, reason: "ssh-browsing-unavailable", error: "" })?.text).toBe(none);
    });
  });

  test("(b) the first account read failed (the D7 case): the read's error and Choose an account", () => {
    const d7 = githubGates({ state: "error", source: "project", project: { eligible: true, configured: false, login: null }, ghActive: false,
      reviewViewer: null, localGitHub: false });
    expect(gate.reviewsScreen("error", d7.reviewConnected, d7.reviewReason)).toEqual({ kind: "legacy" });
    // F-007: without the CLI's category prefix, as in (a).
    const shown = reason({ state: "error", connected: d7.connected, reason: d7.reason,
      error: "unavailable: Could not list accounts. Check that GitHub CLI supports multiple accounts." });
    expect(shown?.text).toBe("GitHub could not be read for this project: Could not list accounts. Check that GitHub CLI supports multiple accounts.");
    expect(shown?.actionLabel).toBe("Choose an account");
    acted = 0;
    shown!.onAction();
    expect(acted).toBe(1);
  });

  test("none while GitHub is connected, while the account is read, or where Reviews draws a reason screen instead of the list", () => {
    expect(reason({ state: "ready", connected: true, reason: null, error: "" })).toBeUndefined();
    expect(reason({ state: "loading", connected: false, reason: null, error: "" })).toBeUndefined();
    for (const closed of ["no-repository", "skipped", "no-account", "ssh-host-unavailable"] as const) {
      expect(reason({ state: "ready", connected: false, reason: closed, error: "" })).toBeUndefined();
    }
  });
});

describe("AC3: Choose a pull request", () => {
  test("offered only while GitHub is connected; it opens the GitHub group on Pull requests and changes nothing else", () => {
    expect(gate.choosePullRequest(false)).toBeUndefined();
    const choose = gate.choosePullRequest(true);
    expect(typeof choose).toBe("function");
    // The same callback on every render, so the Reviews list does not re-render for it.
    expect(gate.choosePullRequest(true)).toBe(choose);
    prefs.setPrefs({ sidePanel: null, sidePanelSub: { session: "agents", code: "files", github: "issues" } });
    choose!();
    const after = prefs.getPrefs();
    expect(after.sidePanel).toBe("github");
    expect(after.sidePanelSub).toEqual({ session: "agents", code: "files", github: "pulls" });
  });
});
