// Flow 155 — session-info inspector (AC3–AC8). Pure snapshot + text dump +
// command tokens. TUI chrome is asserted only as an openModal call shape.
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MODAL_PANEL_INNER_WIDTH, formatModalFooter } from "./modal-host";
import {
  SESSION_INFO_COMMANDS,
  SESSION_INFO_FOOTER,
  buildSessionInfoSnapshot,
  formatSessionInfoText,
  isSessionInfoCommand,
  presentSessionInfo,
  sessionBlockCopyText,
  sessionIdCopyText,
  statusModalTabs,
  type OpenModalFn,
} from "./session-info";

const SUMMARY = {
  id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
  title: "Inspect me",
  projectPath: "/tmp/keryx-project",
  createdAt: "2026-08-15T18:55:26.945Z",
  updatedAt: "2026-08-15T19:00:00.000Z",
  messageCount: 4,
  archiveMessageCount: 10,
  compactCount: 1,
  provider: "ollama",
  model: "stale-model",
};

test("isSessionInfoCommand accepts only /status", () => {
  expect(SESSION_INFO_COMMANDS).toEqual(["/status"]);
  expect(isSessionInfoCommand("/status")).toBe(true);
  expect(isSessionInfoCommand("  /status extra")).toBe(true);
  expect(isSessionInfoCommand("/session-info")).toBe(false);
  expect(isSessionInfoCommand("/info")).toBe(false);
  expect(isSessionInfoCommand("/sessions")).toBe(false);
  expect(isSessionInfoCommand("/help")).toBe(false);
});

test("AC3: live selection wins over summary provider/model", () => {
  const snap = buildSessionInfoSnapshot({
    summary: SUMMARY,
    selection: { provider: "openrouter", model: "kimi" },
    version: "0.2.35",
  });
  expect(row(snap.sessionRows, "Session id")).toBe(SUMMARY.id);
  expect(row(snap.sessionRows, "Project")).toBe(SUMMARY.projectPath);
  expect(row(snap.sessionRows, "Provider")).toBe("openrouter");
  expect(row(snap.sessionRows, "Model")).toBe("kimi");
});

test("status exposes unified Routing without a legacy engine toggle", () => {
  const snap = buildSessionInfoSnapshot({ summary: SUMMARY });
  expect(row(snap.sessionRows, "Routing")).toBe("unified");
  const text = formatSessionInfoText(snap);
  expect(text).toMatch(/Routing\s+unified/);
  expect(text).not.toContain("route-v2");
  expect(text).not.toContain("legacy");
});

test("AC3: missing provider/model paint — not a guessed backend", () => {
  const snap = buildSessionInfoSnapshot({
    summary: { id: "id-only", projectPath: "/p" },
    version: "1.0.0",
  });
  expect(row(snap.sessionRows, "Provider")).toBe("—");
  expect(row(snap.sessionRows, "Model")).toBe("—");
  expect(row(snap.sessionRows, "Title")).toBe("—");
});

test("AC4: Parent row only when the session is a fork", () => {
  const fork = buildSessionInfoSnapshot({
    summary: { ...SUMMARY, parentSessionId: "parent-session-id" },
  });
  expect(row(fork.sessionRows, "Parent")).toBe("parent-session-id");

  const root = buildSessionInfoSnapshot({ summary: SUMMARY });
  expect(root.sessionRows.some((r) => r.label === "Parent")).toBe(false);
});

test("AC5: c copies the exact id; y copies a multi-line block that includes it", () => {
  const snap = buildSessionInfoSnapshot({ summary: SUMMARY, version: "0.2.35" });
  expect(sessionIdCopyText(snap)).toBe(SUMMARY.id);
  const block = sessionBlockCopyText(snap);
  expect(block).toContain(SUMMARY.id);
  expect(block).toContain("\n");
  expect(block).toBe(formatSessionInfoText(snap));
});

test("AC8: estimated context is labelled estimate, never billed tokens", () => {
  const estimated = buildSessionInfoSnapshot({
    summary: SUMMARY,
    estimateTokens: 42,
  });
  expect(row(estimated.sessionRows, "Context")).toMatch(/42/);
  expect(row(estimated.sessionRows, "Context").toLowerCase()).toContain("estimate");
  expect(row(estimated.usageRows, "Context estimate").toLowerCase()).toContain("estimate");

  const billed = buildSessionInfoSnapshot({
    summary: SUMMARY,
    usage: { inputTokens: 12, outputTokens: 3 },
    estimateTokens: 99,
  });
  expect(row(billed.sessionRows, "Context").toLowerCase()).not.toContain("estimate");
  expect(row(billed.usageRows, "Last turn input")).toBe("12");
  expect(row(billed.usageRows, "Last turn output")).toBe("3");
  expect(row(billed.usageRows, "Context estimate").toLowerCase()).toContain("estimate");
});

test("Usage tab always exists; missing usage is —; no invented window", () => {
  const snap = buildSessionInfoSnapshot({ summary: SUMMARY });
  expect(row(snap.usageRows, "Last turn input")).toBe("—");
  expect(row(snap.usageRows, "Last turn output")).toBe("—");
  const painted = formatSessionInfoText(snap);
  expect(painted.toLowerCase()).not.toContain("128k");
  expect(painted.toLowerCase()).not.toContain("sandbox");
  expect(painted.toLowerCase()).not.toContain("oauth");
  expect(painted.toLowerCase()).not.toContain("super grok");
});

test("AC6: text dump is a fixed-width block with the same rows", () => {
  const snap = buildSessionInfoSnapshot({
    summary: { ...SUMMARY, parentSessionId: "parent-1" },
    selection: { provider: "fake", model: "fixture" },
    version: "0.2.35",
    usage: { inputTokens: 8, outputTokens: 2 },
    estimateTokens: 20,
  });
  const text = formatSessionInfoText(snap);
  expect(text).toContain("Session");
  expect(text).toContain("Usage");
  expect(text).toContain("Title");
  expect(text).toContain("Inspect me");
  expect(text).toContain("Version");
  expect(text).toContain("0.2.35");
  expect(text).toContain(SUMMARY.id);
  expect(text).toContain("/tmp/keryx-project");
  expect(text).toContain("fake");
  expect(text).toContain("fixture");
  expect(text).toContain("parent-1");
  expect(text).toContain("UTC");
  expect(text).toContain("Messages");
  expect(text).toContain("Compactions");
});

test("AC5: presentSessionInfo c copies id and y copies the block via the host clipboard path", () => {
  const snap = buildSessionInfoSnapshot({ summary: SUMMARY, version: "0.2.35" });
  const copied: string[] = [];
  const toasts: string[] = [];
  let keyHandler: ((key: { name: string; sequence: string }) => void) | undefined;
  presentSessionInfo(
    (_otui, _chrome, input) => ({
      close: () => input.onClose?.(),
      setTab: () => {},
      activeTab: () => "session",
    }),
    {},
    {},
    {
      snapshot: snap,
      copyText: (text) => copied.push(text),
      toast: (message) => toasts.push(message),
      onKeypress: (handler) => {
        keyHandler = handler;
        return () => {
          keyHandler = undefined;
        };
      },
    },
  );
  expect(keyHandler).toBeDefined();
  keyHandler?.({ name: "c", sequence: "c" });
  expect(copied[0]).toBe(SUMMARY.id);
  expect(toasts).toEqual(["Copied to clipboard"]);
});

test("AC2: presentSessionInfo calls host openModal with Session + Usage tabs", () => {
  const snap = buildSessionInfoSnapshot({ summary: SUMMARY, version: "0.2.35" });
  const calls: unknown[] = [];
  const openModal: OpenModalFn = (_otui, _chrome, input) => {
    calls.push(input);
    return { close: () => {}, setTab: () => {}, activeTab: () => input.initialTab ?? input.tabs[0]?.id ?? "" };
  };
  presentSessionInfo(openModal, {}, {}, { snapshot: snap, copyText: () => {}, toast: () => {} });
  expect(calls).toHaveLength(1);
  const input = calls[0] as {
    title: string;
    tabs: { id: string; label: string }[];
    initialTab?: string;
    contentRows?: number;
  };
  expect(input.title).toBe("/status");
  expect(input.tabs.map((t) => t.id)).toEqual(["status", "context"]);
  expect(input.initialTab).toBe("status");
  expect(input.contentRows).toBe(snap.sessionRows.length + snap.usageRows.length);
  expect((input as { footer?: { key: string; label: string }[] }).footer?.map((item) => item.key)).toEqual([
    "c",
    "←/→",
    "esc",
  ]);
  expect(formatModalFooter(SESSION_INFO_FOOTER).length).toBeLessThanOrEqual(MODAL_PANEL_INNER_WIDTH);
});

/**
 * Structural-guard helper (docs/requirements/keryx-shell-split): concatenates
 * every non-test `.ts` source file under this module directory, recursively,
 * so a module-boundary check keeps covering the code once `tui-shell.ts` is
 * split into `src/tui/shell/*.ts` instead of breaking outright because the
 * call site it used to read moved to a different file. `exclude` names files
 * whose own identifier DEFINITIONS would make a presence check vacuous (e.g.
 * the file that defines the symbol a sibling call site is expected to use),
 * or a SEPARATE surface that must be checked independently (see below).
 */
function readTuiModuleSources(exclude: readonly string[] = []): string {
  const dir = import.meta.dir;
  const excluded = new Set(exclude);
  const collect = (d: string): string[] =>
    readdirSync(d, { withFileTypes: true }).flatMap((entry) => {
      const full = join(d, entry.name);
      if (entry.isDirectory()) return collect(full);
      if (!entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts")) return [];
      if (excluded.has(entry.name)) return [];
      return [full];
    });
  return collect(dir)
    .map((file) => readFileSync(file, "utf8"))
    .join("\n");
}

// Structural (module-boundary), not behavioural — kept as a text audit on
// purpose (see audits-tui-other.md's Notes: session-info.ts is small and
// stable, unlike the 6853-line tui-shell.ts).
//
// This test used to check `` `${tui}\n${chat}` `` as ONE concatenated blob
// for `/openSessionInfo/`. That combined check cannot tell "both surfaces
// wire it" from "only one does" — a real coverage gap (flagged in
// audits-tui-other.md's "Corrections" notes), not a deliberate design
// choice: both `tui-shell.ts` (:4970) and `chat-shell.ts` (:547) currently
// call `openSessionInfo` independently, in their own `/status` handlers, so
// splitting this into two per-file assertions costs nothing today and would
// have caught a regression that dropped only one of the two wire-ups. The
// tui-shell.ts side is scanned across the whole module directory (excluding
// session-info.ts, which DEFINES `openSessionInfo` and would make the
// presence check vacuous, and chat-shell.ts, kept as its own independent
// assertion) so it survives tui-shell.ts being split; chat-shell.ts itself
// (683 lines) is not part of that split, so it is read directly.
test("AC2: TUI call sites import openModal from the host and do not fork overlayBox", () => {
  const hostImport = /openModal[\s\S]*from\s*["']\.\/modal-host["']|from\s*["']\.\/modal-host["'][\s\S]*openModal/;
  const tuiModuleSource = readTuiModuleSources(["session-info.ts", "chat-shell.ts"]);
  const chat = readFileSync(join(import.meta.dir, "chat-shell.ts"), "utf8");
  const local = readFileSync(join(import.meta.dir, "session-info.ts"), "utf8");
  expect(local).toMatch(hostImport);
  expect(tuiModuleSource).toMatch(/openSessionInfo/);
  expect(chat).toMatch(/openSessionInfo/);
  expect(local).not.toMatch(/overlayBox/);
  expect(tuiModuleSource).not.toMatch(/overlayBox\([^)]*session-info/);
});

test("Context tab is always present; Workspaces and Flow only when linked", () => {
  const empty = buildSessionInfoSnapshot({ summary: SUMMARY, estimateTokens: 40 });
  expect(statusModalTabs(empty).map((tab) => tab.id)).toEqual(["status", "context"]);
  expect(empty.context.total).toBe(40);
  expect(empty.context.estimated).toBe(true);
  expect(formatSessionInfoText(empty)).toContain("Context");

  const linked = buildSessionInfoSnapshot({
    summary: SUMMARY,
    sessionText: `used workspace-alpha and flow 154`,
    workspaces: [{ id: "workspace-alpha", title: "Alpha", status: "active", resources: [] }],
    flows: [
      {
        id: "154",
        slug: "modal-chrome",
        title: "Chrome",
        status: "in-progress",
        dir: ".metaproject/flows/154-modal-chrome",
        tasksDone: 1,
        tasksTotal: 3,
        sessionIds: [],
        prUrl: null,
        createdAt: SUMMARY.createdAt,
        updatedAt: SUMMARY.updatedAt,
        source: "description",
        tasks: [],
      },
    ],
  });
  expect(linked.hasWorkspaces).toBe(true);
  expect(linked.hasFlows).toBe(true);
  expect(statusModalTabs(linked).map((tab) => tab.id)).toEqual(["status", "context", "workspaces", "flow"]);
  expect(formatSessionInfoText(linked)).toContain("workspace-alpha");
  expect(formatSessionInfoText(linked)).toContain("154");
});

function row(rows: { label: string; value: string }[], label: string): string {
  const found = rows.find((r) => r.label === label);
  expect(found).toBeDefined();
  return found?.value ?? "";
}

test("provider-reported window and rate limit appear; missing stays em-dash", () => {
  const withLimits = buildSessionInfoSnapshot({
    summary: SUMMARY,
    estimateTokens: 40,
    limits: {
      contextWindow: 200000,
      contextSource: "live-models",
      rateLimit: { requestsRemaining: 19, requestsLimit: 20 },
      balance: { currency: "USD", total: 6.19, exact: true },
    },
  });
  expect(row(withLimits.usageRows, "Context window")).toBe("200,000");
  expect(row(withLimits.usageRows, "Rate limit")).toContain("19/20");
  expect(row(withLimits.usageRows, "Balance")).toBe("$6.19");
  expect(row(withLimits.sessionRows, "Context")).toContain("200,000");
  expect(withLimits.context.window).toBe(200000);
  const painted = formatSessionInfoText(withLimits);
  expect(painted).toContain("200,000");
  expect(painted.toLowerCase()).toContain("provider-reported");

  const missing = buildSessionInfoSnapshot({ summary: SUMMARY });
  expect(row(missing.usageRows, "Context window")).toBe("—");
  expect(missing.usageRows.some((r) => r.label === "Rate limit")).toBe(false);
  expect(missing.usageRows.some((r) => r.label === "Balance")).toBe(false);
});

test("ADR-0001 P5: model profile rows follow Routing in the Status tab and the text dump", () => {
  const snap = buildSessionInfoSnapshot({
    summary: SUMMARY,
    modelProfileRows: [
      { label: "Model profile", value: "api chat-completions (curated) · cache unknown" },
      { label: "Probe", value: "cache.mode unknown: run `keryx model probe grok/x` to measure" },
    ],
  });
  const labels = snap.sessionRows.map((r) => r.label);
  expect(labels.slice(labels.indexOf("Routing"), labels.indexOf("Routing") + 3)).toEqual(["Routing", "Model profile", "Probe"]);
  expect(formatSessionInfoText(snap)).toContain("keryx model probe grok/x");
  expect(buildSessionInfoSnapshot({ summary: SUMMARY }).sessionRows.some((r) => r.label === "Model profile")).toBe(false);
});
