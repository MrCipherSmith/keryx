// Flow 060 — OpenTUI shell Phase 1 headless tests.
//
// Proves the driver → TuiShell → OpenTUI-buffer render path WITHOUT a real TTY:
// a scripted provider is driven through `runAgentTurn` with the `TuiShell`
// `AgentIO` (createTuiAgentIo), then the captured frame is asserted to contain the
// streamed assistant text and a tool line. `@opentui/core` is optional + loaded
// via dynamic import; the tests skip when it is absent.
import { APPROVAL_CAUSES, approvalCauseLine } from "../commands/approval-cause";
import { buildMainQueueHelp, buildMainQueueRow } from "./main-queue-view";
import { QUEUE_FORCE_HELP } from "./main-queue";
import { describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describeAutomaticReviewMode } from "../commands/automatic-review";
import packageJson from "../../package.json" with { type: "json" };
import {
  composerHeightForLines,
  createShellChrome,
  COMPOSER_MAX_ROWS,
  COMPOSER_MIN_ROWS,
  SIDEBAR_TEXT_WIDTH,
} from "./shell-chrome";
import {
  applyRuntimeSwitchToSlate,
  attachBlockIo,
  freshSlateSessionRef,
  attachUsageIo,
  createTuiAgentIo,
  describeModePickerOption,
  describeModeRow,
  estimateContextTokens,
  fmtTokens,
  isShellApproved,
  isUserPromptApprovalCard,
  mountCwdPanel,
  mountTitlePanel,
  resolveSidebarMetadata,
  onKeypress,
  pickShellApproval,
  routeBusyMessage,
  recordTurnTaskCostBestEffort,
  shouldAutoApproveReadOnlySpawn,
  pickSearchProviderStep,
  adaptiveSelectHeight,
  selectBoxHeight,
  filterConnectedDetectedProviders,
  searchProviderWizardInTui,
  selectSearchProviderAndReport,
  shortenCwd,
  SIDE_WORKER_DENIED_TOOL_NAMES,
  isToolAvailableToSideWorker,
  type BlockSink,
} from "./tui-shell";
import {
  appendUserEcho,
  createBlockMount,
  createBlockNavController,
  createBlockRegistry,
  createBlockView,
  createSegmentView,
  EVICTED_BLOCK_TEXT,
  MAX_THOUGHT_LINES,
  type BlockState,
} from "./transcript-blocks";
import { hugWidth } from "../lib/md-blocks";
import { applyThemeId, getTheme, getThemeId } from "./theme";
import { commandsForMode, filterCommands } from "../commands/agent-commands";
import { runAgentTurn } from "../commands/agent";
import type { AgentDeps } from "../commands/agent";
import { createForegroundOperationOwner } from "./foreground-operation";
import { executePlanCommand } from "../session/commands/plan";
import { executeReasoningCommand } from "../session/commands/reasoning";
import { builtinReadOnlyTools } from "../harness/tool/builtin/interactive-tools";
import { readTaskCostStore, taskCostKey } from "../harness/routing/task-cost";
import * as modelProfiles from "../harness/routing/model-profile";
import { setModelProfileField } from "../harness/routing/model-profile";
import type { NormalizedEvent, NormalizedMessage, ProviderDescription } from "../harness/provider/types";
import type { DetectedProvider } from "../commands/select";
import { readSlate, writeSlate } from "../session/slate";
import { ensureSlateOpened, recordSlateTouch, type SlateSessionRef } from "../session/slate-lifecycle";
import { openSession } from "../session/store";
import type {
  SearchConnectionResult,
  SearchProviderController,
  SearchProviderDescriptor,
  SearchProviderId,
  SearchSelectionResult,
} from "../harness/search";
import type { SearchFieldDescriptor } from "../harness/search/types";
// Shell-split P2: the four STRUCTURAL audits in this file ("this module tree
// must never do X") scan every production file under src/tui/ through this
// already-exported helper (also used by src/lib/import-policy.ts's own tests)
// instead of just tui-shell.ts, so they keep covering the code once the
// god-file is split into src/tui/shell/*.ts.
import { listSourceFiles } from "../lib/import-policy";
import { addProviderAccount } from "../lib/provider-accounts";

async function loadOpenTui(): Promise<{
  core: typeof import("@opentui/core");
  testing: typeof import("@opentui/core/testing");
} | undefined> {
  try {
    // SEQUENTIAL, never `Promise.all`: the two entrypoints share a module cycle
    // (`core-slot.ts` extends `Renderable`), and evaluating them concurrently
    // hits the cycle mid-initialization — `Cannot access 'Renderable' before
    // initialization` / `… 'TestWriteStream' …`. Awaiting core first settles it.
    const core = await import("@opentui/core");
    const testing = await import("@opentui/core/testing");
    return { core, testing };
  } catch {
    return undefined;
  }
}

/**
 * Loaded ONCE, at module scope, so an absent optional dependency SKIPS the
 * renderer tests instead of passing them — the same shape `chat-shell.test.ts`
 * and `shell-chrome.test.ts` already use.
 *
 * Every renderer test below used to `return` early when the dependency was
 * missing, which bun reports as a PASS: on a platform whose prebuilt native
 * binary does not resolve they became silent no-ops and the run still went
 * green. That is fine for a developer, and useless as the per-platform evidence
 * O-3 needs — so the absence is now visible as a skip, which
 * `scripts/opentui-tests-no-skips.ts` turns into a hard CI failure. Flow 114
 * converted the first three; the remaining 13 followed, so `otuiTest` is now
 * the ONLY way a test in this file reaches a renderer.
 */
const OTUI = await loadOpenTui();
const otuiTest = test.skipIf(OTUI === undefined);

/** The bundle, inside a body that only runs when it is present. */
function requireOtui(): NonNullable<Awaited<ReturnType<typeof loadOpenTui>>> {
  if (OTUI === undefined) {
    throw new Error("unreachable: otuiTest skips without the optional TUI dependency");
  }
  return OTUI;
}

/** Minimal scripted ProviderPort: replays a fixed event list per stream() call. */
function scriptedProvider(scripts: Partial<NormalizedEvent>[][]): AgentDeps["provider"] {
  let call = 0;
  const description: ProviderDescription = {
    capabilities: {
      streaming: true,
      toolCalls: true,
      parallelToolCalls: false,
      structuredOutput: false,
      reasoningMetadata: false,
      promptCaching: false,
      vision: false,
      tokenCounting: false,
      modelListing: false,
    },
    descriptor: { providerId: "scripted" },
  };
  return {
    describe: () => description,
    stream: (_request, opts) => {
      const events = scripts[call] ?? [];
      call += 1;
      return (async function* (): AsyncGenerator<NormalizedEvent> {
        let sequence = 0;
        for (const partial of events) {
          yield { sequence: sequence++, attemptId: opts.attemptId, kind: "model_end", ...partial } as NormalizedEvent;
        }
      })();
    },
  };
}

function jsonResponse(data: unknown, ok = true, status = ok ? 200 : 400): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function createMockFetch(
  impl: (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => Promise<Response>,
): typeof fetch {
  const mocked: typeof fetch = Object.assign(
    (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => impl(input, init),
    {
      preconnect: async () => {},
    },
  );
  return mocked;
}

let idCounter = 0;
const fixedIdSeq = (): (() => string) => {
  idCounter = 0;
  return () => `id-${idCounter++}`;
};

otuiTest("driver → TuiShell renders streamed assistant text + a tool line (headless)", async () => {
  const otui = requireOtui();
  const { renderer, flush, captureCharFrame } = await otui.testing.createTestRenderer({ width: 80, height: 20 });
  const transcript = new otui.core.BoxRenderable(renderer, { id: "transcript", flexGrow: 1, flexDirection: "column" });
  renderer.root.add(transcript);
  const io = createTuiAgentIo(otui.core, renderer, transcript);

  const provider = scriptedProvider([
    // Round 1: a get_cwd tool call.
    [
      { kind: "tool_call_start", toolCallId: "c1", toolName: "get_cwd" },
      { kind: "tool_call_end", toolCallId: "c1", input: "{}" },
      { kind: "model_end" },
    ],
    // Round 2: the final answer text.
    [{ kind: "text_delta", text: "Your directory is set." }, { kind: "model_end" }],
  ]);
  const deps: AgentDeps = {
    provider,
    providerId: "scripted",
    modelId: "m",
    tools: builtinReadOnlyTools(tmpdir()),
    systemInstruction: "sys",
    idSeq: fixedIdSeq(),
  };

  await runAgentTurn(io, deps, [], "where am I?");
  await flush();
  const frame = captureCharFrame();
  expect(frame).toContain("Your directory is set."); // streamed assistant text rendered
  expect(frame).toContain("get_cwd"); // tool call line rendered
  renderer.destroy();
});

otuiTest("assistant markdown renders bold/bullets without raw markers (headless, chrome parity)", async () => {
  const otui = requireOtui();
  const { renderer, flush, captureCharFrame } = await otui.testing.createTestRenderer({ width: 80, height: 12 });
  const transcript = new otui.core.BoxRenderable(renderer, { id: "transcript", flexGrow: 1, flexDirection: "column" });
  renderer.root.add(transcript);
  const io = createTuiAgentIo(otui.core, renderer, transcript);
  const provider = scriptedProvider([
    [{ kind: "text_delta", text: "**Bold** text\n- item one" }, { kind: "model_end" }],
  ]);
  const deps: AgentDeps = {
    provider,
    providerId: "scripted",
    modelId: "m",
    tools: builtinReadOnlyTools(tmpdir()),
    systemInstruction: "sys",
    idSeq: fixedIdSeq(),
  };
  await runAgentTurn(io, deps, [], "md");
  await flush();
  const frame = captureCharFrame();
  expect(frame).toContain("Bold"); // bold word rendered
  expect(frame).not.toContain("**"); // raw bold markers stripped
  expect(frame).toContain("•"); // bullet glyph rendered
  renderer.destroy();
});

otuiTest("live /-dropdown filters commands as you type (headless reactivity)", async () => {
  const otui = requireOtui();
  const { renderer, mockInput, flush, captureCharFrame } = await otui.testing.createTestRenderer({ width: 80, height: 12 });
  const menu = new otui.core.SelectRenderable(renderer, {
    id: "menu",
    width: 80,
    height: 6,
    visible: false,
    options: commandsForMode("agent"),
  });
  renderer.root.add(menu);
  const input = new otui.core.InputRenderable(renderer, { id: "prompt" });
  renderer.root.add(input);
  input.focus();
  input.on(otui.core.InputRenderableEvents.INPUT, () => {
    const matches = filterCommands(input.value, "agent");
    if (matches.length > 0) {
      menu.options = matches;
      menu.visible = true;
    } else {
      menu.visible = false;
    }
  });

  await mockInput.pressKeys(["/", "h"]);
  await flush();
  expect(input.value).toBe("/h");
  expect(menu.visible).toBe(true);
  const frame = captureCharFrame();
  expect(frame).toContain("/help");
  expect(frame).not.toContain("/clear"); // filtered out by the `h` prefix
  renderer.destroy();
});

test("isShellApproved: only explicit y/yes approves (default-deny)", () => {
  expect(isShellApproved("y")).toBe(true);
  expect(isShellApproved("Y")).toBe(true);
  expect(isShellApproved("yes")).toBe(true);
  expect(isShellApproved(" yes ")).toBe(true);
  expect(isShellApproved("n")).toBe(false);
  expect(isShellApproved("no")).toBe(false);
  expect(isShellApproved("")).toBe(false);
  expect(isShellApproved("yep")).toBe(false);
});

test("shouldAutoApproveReadOnlySpawn: hookAsk overrides the read_only fast path (review finding 5)", () => {
  // Ordinary read_only spawn: still auto-approved, unchanged behavior.
  expect(shouldAutoApproveReadOnlySpawn("read_only", undefined)).toBe(true);
  expect(shouldAutoApproveReadOnlySpawn("read_only", false)).toBe(true);
  // A `PreToolUse` hook tightened THIS spawn to `ask` — must not be waved
  // through, exactly like `publishLease`/`credentials` never are.
  expect(shouldAutoApproveReadOnlySpawn("read_only", true)).toBe(false);
  // A tainted call needs the operator even when the child is read-only.
  expect(shouldAutoApproveReadOnlySpawn("read_only", false, true)).toBe(false);
  expect(shouldAutoApproveReadOnlySpawn("read_only", false, false)).toBe(true);
  // `general` mode was never auto-approved and hookAsk changes nothing there.
  expect(shouldAutoApproveReadOnlySpawn("general", undefined)).toBe(false);
  expect(shouldAutoApproveReadOnlySpawn("general", true)).toBe(false);
  // A read_only child in a linked project reads outside this project: it is always asked.
  expect(shouldAutoApproveReadOnlySpawn("read_only", false, false, true)).toBe(false);
  expect(shouldAutoApproveReadOnlySpawn("read_only", false, false, false)).toBe(true);
});

test("isUserPromptApprovalCard: routes user_prompt away from the schedule confirmation (review finding C)", () => {
  // The `UserPromptSubmit` hook-ask shape (`agent.ts`'s `alwaysAsk`+`card` on
  // the synthetic tool `user_prompt`) must be recognised so it is NOT routed
  // to `confirmScheduleCard`'s "Create this schedule and install its
  // background timer?" wording — the two calls share `alwaysAsk`+`card` but
  // not a question.
  expect(isUserPromptApprovalCard("user_prompt")).toBe(true);
  // `schedule_create` (and everything else carrying `alwaysAsk`+`card`) must
  // still fall through to the schedule confirmation unchanged.
  expect(isUserPromptApprovalCard("schedule_create")).toBe(false);
  expect(isUserPromptApprovalCard("shell_exec")).toBe(false);
  expect(isUserPromptApprovalCard("spawn_subagent")).toBe(false);
});

test("estimateContextTokens: ~4 chars/token over the history", () => {
  expect(estimateContextTokens([])).toBe(0);
  expect(estimateContextTokens([{ content: "abcd" }])).toBe(1);
  expect(estimateContextTokens([{ content: "a".repeat(400) }, { content: "b".repeat(400) }])).toBe(200);
});

test("fmtTokens: compact K formatting", () => {
  expect(fmtTokens(0)).toBe("0");
  expect(fmtTokens(999)).toBe("999");
  expect(fmtTokens(1000)).toBe("1.0K");
  expect(fmtTokens(1234)).toBe("1.2K");
  expect(fmtTokens(22000)).toBe("22.0K");
});

// The clamp under test is `shell-chrome.ts`'s — the one the shipped chrome's
// `syncComposerHeight` calls. A duplicate used to live in `tui-shell.ts` with no
// production caller left, so this test guarded an orphan.
test("composerHeightForLines: grow then clamp (vertical scroll above max)", () => {
  expect(composerHeightForLines(0)).toBe(COMPOSER_MIN_ROWS);
  expect(composerHeightForLines(1)).toBe(1);
  expect(composerHeightForLines(3)).toBe(3);
  expect(composerHeightForLines(6)).toBe(COMPOSER_MAX_ROWS);
  expect(composerHeightForLines(20)).toBe(COMPOSER_MAX_ROWS);
  expect(composerHeightForLines(20, 8)).toBe(8);
  expect(composerHeightForLines(NaN)).toBe(COMPOSER_MIN_ROWS);
});

test("selectBoxHeight: described items need 2 rows each so all stay visible (flow 084)", () => {
  // Regression: the provider picker showed descriptions (2 rows/item) but was
  // sized `= count`, so `maxVisibleItems = floor(height/2)` hid all but the first.
  // With descriptions, every item must survive floor(height / 2).
  for (const count of [1, 2, 3, 4]) {
    const h = selectBoxHeight(count, true);
    expect(Math.floor(h / 2)).toBeGreaterThanOrEqual(count);
  }
  expect(selectBoxHeight(3, true)).toBe(6); // 3 providers → 6 rows
  // Without descriptions, 1 row per item.
  expect(selectBoxHeight(3, false)).toBe(3);
  expect(Math.floor(selectBoxHeight(4, false) / 1)).toBeGreaterThanOrEqual(4);
  // Capped so a huge list scrolls instead of overflowing the screen.
  expect(selectBoxHeight(100, true)).toBe(16);
  expect(selectBoxHeight(100, true, 8)).toBe(8);
  // Never returns 0 rows for an empty list.
  expect(selectBoxHeight(0, true)).toBe(2);
  expect(selectBoxHeight(0, false)).toBe(1);
});

test("adaptiveSelectHeight: grows to available for a big list, min 1/4 of parent, never overflows", () => {
  // Small list: fills to its content size, but at least 1/4 of the available height.
  expect(adaptiveSelectHeight(1, 24)).toBe(Math.floor(24 / 4)); // min = 6
  expect(adaptiveSelectHeight(3, 24, 1)).toBe(6); // min dominates (3 < 6)
  // List taller than 1/4: grows with content.
  expect(adaptiveSelectHeight(10, 24)).toBe(10);
  // Huge list: capped at the full available height (scrolls within it).
  expect(adaptiveSelectHeight(500, 24)).toBe(24);
  // per=2 (described items) doubles content rows, still capped at available.
  expect(adaptiveSelectHeight(100, 40, 2)).toBe(40);
  expect(adaptiveSelectHeight(6, 40, 2)).toBe(12);
  // Never overflows available even with degenerate inputs.
  expect(adaptiveSelectHeight(1000, 10)).toBe(10);
  expect(adaptiveSelectHeight(0, 10)).toBe(2); // min 1/4 of 10 = 2, never 0
});

test("filterConnectedDetectedProviders: keeps only providers with valid, successful credentials", async () => {
  const detected: DetectedProvider[] = [
    { name: "deepseek", models: ["deepseek-chat"], envKey: "DEEPSEEK_API_KEY", baseUrl: "https://api.deepseek.com" },
    { name: "rapid-mlx", models: ["qwen3.5-9b-4bit"], baseUrl: "http://127.0.0.1:8010" },
    { name: "openrouter", models: ["openai/gpt-4o-mini"], envKey: "OPENROUTER_API_KEY", baseUrl: "https://openrouter.ai/api" },
  ];

  const connected = await filterConnectedDetectedProviders(detected, {
    env: { DEEPSEEK_API_KEY: "good", OPENROUTER_API_KEY: "also-good" },
    fetch: createMockFetch((input) => {
      const hasDeepseek = `${input}`.includes("deepseek");
      const liveModels = hasDeepseek ? ["deepseek-reasoner"] : ["openrouter/gpt-4o"];
      return Promise.resolve(jsonResponse({ data: liveModels.map((id) => ({ id })) }));
    }),
  });

  expect(connected.map((provider) => provider.name).sort()).toEqual(["deepseek", "openrouter", "rapid-mlx"]);
});

test("filterConnectedDetectedProviders: excludes key-required providers when key is missing", async () => {
  const detected: DetectedProvider[] = [
    { name: "deepseek", models: ["deepseek-chat"], envKey: "DEEPSEEK_API_KEY", baseUrl: "https://api.deepseek.com" },
  ];

  const connected = await filterConnectedDetectedProviders(detected, {
    env: {},
    fetch: createMockFetch(() => {
      return Promise.resolve(jsonResponse({ data: [{ id: "deepseek-chat" }] }));
    }),
  });

  expect(connected).toEqual([]);
});

test("filterConnectedDetectedProviders: excludes local providers when the live probe fails", async () => {
  const detected: DetectedProvider[] = [
    { name: "rapid-mlx", models: ["qwen3.5-9b-4bit"], baseUrl: "http://127.0.0.1:8010" },
  ];

  const connected = await filterConnectedDetectedProviders(detected, {
    env: {},
    fetch: createMockFetch(() => Promise.resolve(jsonResponse({ error: "down" }, false, 503))),
  });

  expect(connected).toEqual([]);
});

test("filterConnectedDetectedProviders: excludes key-required providers when live models fail", async () => {
  const detected: DetectedProvider[] = [
    { name: "deepseek", models: ["deepseek-chat"], envKey: "DEEPSEEK_API_KEY", baseUrl: "https://api.deepseek.com" },
  ];

  const connected = await filterConnectedDetectedProviders(detected, {
    env: { DEEPSEEK_API_KEY: "bad" },
    fetch: createMockFetch(() => {
      return Promise.resolve(jsonResponse({ error: "invalid key" }, false, 401));
    }),
  });

  expect(connected).toEqual([]);
});

// --- gap G-2: the working directory is visible on the default surface --------

test("shortenCwd: $HOME collapses, a path that fits is untouched", () => {
  // $HOME → `~`, the same spelling the readline header uses (shared collapseHome).
  expect(shortenCwd(`${homedir()}/goodea/keryx`, 26)).toBe("~/goodea/keryx");
  // Outside $HOME and inside the budget: returned verbatim, no marker added.
  expect(shortenCwd("/etc/hosts", 26)).toBe("/etc/hosts");
  // Exactly at the budget is still a fit — 26 chars, no truncation.
  expect(shortenCwd("/aaaaaaaa/bbbbbbbb/cccccccc", 27)).toBe("/aaaaaaaa/bbbbbbbb/cccccccc");
});

test("shortenCwd: an overlong path drops LEADING segments and keeps the tail", () => {
  const long = "/Users/someone/work/clients/acme/services/api/src";
  const short = shortenCwd(long, 26);
  expect(short.length).toBeLessThanOrEqual(26);
  // The tail identifies the directory, so it must survive intact…
  expect(short.endsWith("/api/src")).toBe(true);
  // …and the head, which does not, is what gets spent.
  expect(short.startsWith("…/")).toBe(true);
  expect(short).not.toContain("Users");
  // Whole segments are dropped, never cut mid-name: every retained segment is a
  // real segment of the input.
  for (const seg of short.split("/").slice(1)) {
    expect(long.split("/")).toContain(seg);
  }
  // The budget is spent greedily — one more segment would not have fit.
  expect(`…/clients/${short.slice(2)}`.length).toBeGreaterThan(26);
});

test("shortenCwd: a pathological single long segment keeps its own tail", () => {
  // No separator to cut at, so the segment itself is truncated from the left.
  const single = `/${"z".repeat(80)}tail`;
  const short = shortenCwd(single, 26);
  expect(short.length).toBe(26);
  expect(short.startsWith("…")).toBe(true);
  expect(short.endsWith("tail")).toBe(true);
  // Degenerate budgets never overflow and never throw.
  expect(shortenCwd("/some/where", 1)).toBe("…");
  expect(shortenCwd("/some/where", 0)).toBe("");
  expect(shortenCwd("/some/where", -5)).toBe("");
});

otuiTest("G-2: the shipped sidebar shows the working directory, tail-first and unclipped", async () => {
  const otui = requireOtui();
  const setup = await otui.testing.createTestRenderer({ width: 90, height: 24 });
  const chrome = await createShellChrome(otui.core, setup.renderer, {
    title: "keryx · agent",
    status: "s/m",
    footerHint: "/ commands",
    placeholder: "ask keryx",
    commands: commandsForMode("agent"),
  });
  // The SHIPPED panel and the SHIPPED budget — not a replica.
  //
  // This cwd sits ON the boundary deliberately: at the correct budget the
  // greediest fit is exactly 30 chars, and at the next segment out it is 33 — so
  // a budget that forgot the sidebar's border and padding (34) would pick the
  // 33-char form, which the 30-column column cannot render. A path whose
  // shortening happens to be identical at 30 and 34 would let a wrong budget
  // through, which is precisely what an earlier draft of this test did.
  const cwd = "/Users/someone/dd/ccc/aaaaaaaaaa/bbbbbbbbb/src";
  mountCwdPanel(otui.core, setup.renderer, chrome.sidebarTop, cwd);
  await setup.flush();
  const frame = setup.captureCharFrame();

  expect(frame).toContain("Directory"); // the panel label
  const expected = shortenCwd(cwd, SIDEBAR_TEXT_WIDTH);
  expect(expected).toBe("…/ccc/aaaaaaaaaa/bbbbbbbbb/src");
  expect(expected.length).toBe(SIDEBAR_TEXT_WIDTH); // exactly fills the column
  // Present in full: a value shortened to a wrong budget is cut off by the
  // layout, and this fails.
  expect(frame).toContain(expected);
  expect(expected.endsWith("/src")).toBe(true);
  // …and on ONE row: a value over budget wraps into a second sidebar line
  // (measured: `…/dd/ccc/aaaaaaaaaa/bbbbbbbbb/` + `src`), which is the visible
  // symptom `toContain` above rejects.
  const rows = frame.split("\n").filter((line) => line.includes("…/") || line.includes("/src"));
  expect(rows.length).toBe(1);
  // The sidebar CELL — everything right of the column's border rule — stays
  // inside the text budget.
  const cell = rows[0]?.slice((rows[0]?.lastIndexOf("│") ?? -1) + 1) ?? "";
  expect(cell.trim().length).toBeLessThanOrEqual(SIDEBAR_TEXT_WIDTH);

  chrome.destroy();
  setup.renderer.destroy();
});

otuiTest("flow 266 AC11/AC12: the shipped sidebar title shows keryx + the running version", async () => {
  const otui = requireOtui();
  const setup = await otui.testing.createTestRenderer({ width: 90, height: 24 });
  const chrome = await createShellChrome(otui.core, setup.renderer, {
    title: "keryx · agent",
    status: "s/m",
    footerHint: "/ commands",
    placeholder: "ask keryx",
    commands: commandsForMode("agent"),
  });
  mountTitlePanel(otui.core, setup.renderer, chrome.sidebarTop);
  await setup.flush();
  const frame = setup.captureCharFrame();

  expect(frame).toContain("keryx");
  expect(frame).toContain(`v${packageJson.version}`);

  chrome.destroy();
  setup.renderer.destroy();
});

test("resolveSidebarMetadata reads branch via the injected git runner", () => {
  const git = (args: string[], _cwd: string): string | undefined => {
    if (args[0] === "rev-parse") {
      return "feature/sidebar-ui";
    }
    return undefined;
  };
  expect(resolveSidebarMetadata("/tmp/unused", git).branch).toBe("feature/sidebar-ui");
  expect(resolveSidebarMetadata("/tmp/unused", () => undefined).branch).toBeUndefined();
  expect(resolveSidebarMetadata("/tmp/unused", () => "HEAD").branch).toBeUndefined();
});

otuiTest("G-2: the shipped sidebar shows the current git branch", async () => {
  const otui = requireOtui();
  const setup = await otui.testing.createTestRenderer({ width: 90, height: 24 });
  const chrome = await createShellChrome(otui.core, setup.renderer, {
    title: "keryx · agent",
    status: "s/m",
    footerHint: "/ commands",
    placeholder: "ask keryx",
    commands: commandsForMode("agent"),
  });
  try {
    mountCwdPanel(otui.core, setup.renderer, chrome.sidebarTop, "/tmp/keryx-unused", {
      branch: "feature/sidebar-ui",
    });
    await setup.flush();
    const frame = setup.captureCharFrame();

    expect(frame).toContain("Directory");
    expect(frame).toContain("Branch");
    expect(frame).toContain("feature/sidebar-ui");
    expect(frame).not.toContain("https://github.com/");
  } finally {
    chrome.destroy();
    setup.renderer.destroy();
  }
});

// --- gap G-1: per-turn AND cumulative usage, not one instead of the other ----

otuiTest("G-1: attachUsageIo keeps the per-turn line AND adds the cumulative counter", async () => {
  const otui = requireOtui();
  const setup = await otui.testing.createTestRenderer({ width: 90, height: 24 });
  const chrome = await createShellChrome(otui.core, setup.renderer, {
    title: "keryx · agent",
    status: "s/m",
    footerHint: "/ commands",
    placeholder: "ask keryx",
    commands: commandsForMode("agent"),
    headerMeta: "↑0 ↓0",
  });
  // The real composition the shell installs: the base IO, then the wrapper, with
  // both sinks pointed at real renderables so ONE frame shows both readings.
  const io = createTuiAgentIo(otui.core, setup.renderer, chrome.transcript);
  const sbContext = new otui.core.TextRenderable(setup.renderer, { id: "sb-ctx-v", content: "0 tokens" });
  chrome.sidebarTop.add(sbContext);
  let exactSeen = 0;
  attachUsageIo(io, {
    setHeaderMeta: (text) => chrome.setHeaderMeta(text),
    setContextTotal: (total) => {
      sbContext.content = `${total.toLocaleString()} tokens`;
    },
    onExactUsage: () => {
      exactSeen += 1;
    },
  });

  const provider = scriptedProvider([
    [
      { kind: "usage_update", usage: { inputTokens: 1200, outputTokens: 34 } },
      { kind: "text_delta", text: "done" },
      { kind: "model_end" },
    ],
  ]);
  const deps: AgentDeps = {
    provider,
    providerId: "scripted",
    modelId: "m",
    tools: builtinReadOnlyTools(tmpdir()),
    systemInstruction: "sys",
    idSeq: fixedIdSeq(),
  };
  await runAgentTurn(io, deps, [], "cost?");
  await setup.flush();
  const frame = setup.captureCharFrame();

  // Per-turn: what THIS turn cost, exact numbers, in the transcript (flow 050).
  expect(frame).toContain("↑1200 ↓34 tokens");
  // Cumulative: the session's context budget, compacted, in the header + sidebar.
  expect(frame).toContain("↑1.2K ↓34");
  expect(frame).toContain("1,234 tokens");
  expect(exactSeen).toBe(1);

  chrome.destroy();
  setup.renderer.destroy();
});

otuiTest("G-1: a 0/0 usage report prints no per-turn line and does not retire the estimate", async () => {
  const otui = requireOtui();
  const setup = await otui.testing.createTestRenderer({ width: 90, height: 24 });
  const chrome = await createShellChrome(otui.core, setup.renderer, {
    title: "keryx · agent",
    status: "s/m",
    footerHint: "/ commands",
    placeholder: "ask keryx",
    commands: commandsForMode("agent"),
  });
  const io = createTuiAgentIo(otui.core, setup.renderer, chrome.transcript);
  const metas: string[] = [];
  let exactSeen = 0;
  attachUsageIo(io, {
    setHeaderMeta: (text) => metas.push(text),
    setContextTotal: () => {},
    onExactUsage: () => {
      exactSeen += 1;
    },
  });

  const provider = scriptedProvider([
    [
      { kind: "usage_update", usage: { inputTokens: 0, outputTokens: 0 } },
      { kind: "text_delta", text: "done" },
      { kind: "model_end" },
    ],
  ]);
  const deps: AgentDeps = {
    provider,
    providerId: "scripted",
    modelId: "m",
    tools: builtinReadOnlyTools(tmpdir()),
    systemInstruction: "sys",
    idSeq: fixedIdSeq(),
  };
  await runAgentTurn(io, deps, [], "cost?");
  await setup.flush();

  // The guard runs AHEAD of the call-through, so a useless `↑0 ↓0 tokens` line
  // is never appended and the shell's estimate fallback still applies.
  expect(setup.captureCharFrame()).not.toContain("tokens");
  expect(metas).toEqual([]);
  expect(exactSeen).toBe(0);

  chrome.destroy();
  setup.renderer.destroy();
});

// A provider that reports only one side must not print `↓undefined`: that guard
// lives in the BASE hook, and wrapping has to leave it intact.
otuiTest("G-1: wrapping preserves the base hook's report-only-what-you-got guard", async () => {
  const otui = requireOtui();
  const setup = await otui.testing.createTestRenderer({ width: 90, height: 24 });
  const transcript = new otui.core.BoxRenderable(setup.renderer, {
    id: "transcript",
    flexGrow: 1,
    flexDirection: "column",
  });
  setup.renderer.root.add(transcript);
  const io = createTuiAgentIo(otui.core, setup.renderer, transcript);
  attachUsageIo(io, { setHeaderMeta: () => {}, setContextTotal: () => {} });

  io.onUsage?.({ inputTokens: 5 });
  await setup.flush();
  const frame = setup.captureCharFrame();
  expect(frame).toContain("↑5 tokens");
  expect(frame).not.toContain("↓");
  setup.renderer.destroy();
});

// Flow 341 (AC3) — a real finished turn's tokens land in the task-cost
// store. Same scripted-provider shape as G-1 above, driven through the SAME
// summing idiom the production `launchTuiAgentShell` dispatch uses (wrap
// `io.onUsage`, sum THIS turn's tokens, call `recordTurnTaskCostBestEffort`
// once the turn settles) — the wiring pin test in
// `task-cost-shell-wiring.test.ts` proves the real closure does exactly this.
otuiTest("flow 341: a finished turn's summed tokens are recorded to the task-cost store", async () => {
  const otui = requireOtui();
  const setup = await otui.testing.createTestRenderer({ width: 90, height: 24 });
  const chrome = await createShellChrome(otui.core, setup.renderer, {
    title: "keryx · agent",
    status: "s/m",
    footerHint: "/ commands",
    placeholder: "ask keryx",
    commands: commandsForMode("agent"),
  });
  const io = createTuiAgentIo(otui.core, setup.renderer, chrome.transcript);
  let turnInputTokens = 0;
  let turnOutputTokens = 0;
  const prevOnUsage = io.onUsage;
  io.onUsage = (usage) => {
    turnInputTokens += usage.inputTokens ?? 0;
    turnOutputTokens += usage.outputTokens ?? 0;
    prevOnUsage?.(usage);
  };

  const provider = scriptedProvider([
    [
      { kind: "usage_update", usage: { inputTokens: 400, outputTokens: 80 } },
      { kind: "text_delta", text: "done" },
      { kind: "model_end" },
    ],
  ]);
  const deps: AgentDeps = {
    provider,
    providerId: "scripted",
    modelId: "m",
    tools: builtinReadOnlyTools(tmpdir()),
    systemInstruction: "sys",
    idSeq: fixedIdSeq(),
  };
  await runAgentTurn(io, deps, [], "cost?");

  const dir = await mkdtemp(join(tmpdir(), "keryx-task-cost-shell-"));
  try {
    await recordTurnTaskCostBestEffort({
      providerId: deps.providerId,
      modelId: deps.modelId,
      inputTokens: turnInputTokens,
      outputTokens: turnOutputTokens,
      success: true,
      userConfigDir: dir,
    });
    const store = readTaskCostStore(dir);
    const key = taskCostKey("scripted", "m", "default");
    expect(store[key]).toHaveLength(1);
    expect(store[key]![0]).toMatchObject({ inputTokens: 400, outputTokens: 80, totalTokens: 480, success: true });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }

  chrome.destroy();
  setup.renderer.destroy();
});

// Flow 341 continued (wired to PR #737's routing classifier) — a passed
// `category` (the turn's classifier outcome, `tui-shell.ts`'s own
// `turnCategory`) is recorded VERBATIM, under its own `(provider, model,
// category)` key, never folded into the `"default"` bucket. A plain `test`,
// not `otuiTest`: this proves `recordTurnTaskCostBestEffort` itself, no
// rendering involved (the shell-side wiring that PRODUCES `turnCategory` is
// pinned separately, in `task-cost-shell-wiring.test.ts`).
test('recordTurnTaskCostBestEffort: a passed category is recorded verbatim, not folded into "default"', async () => {
  const dir = await mkdtemp(join(tmpdir(), "keryx-task-cost-category-"));
  try {
    await recordTurnTaskCostBestEffort({
      providerId: "scripted",
      modelId: "m",
      inputTokens: 100,
      outputTokens: 20,
      success: true,
      category: "coding",
      userConfigDir: dir,
    });
    const store = readTaskCostStore(dir);
    const codingKey = taskCostKey("scripted", "m", "coding");
    const defaultKey = taskCostKey("scripted", "m", "default");
    expect(store[codingKey]).toHaveLength(1);
    expect(store[codingKey]![0]).toMatchObject({ category: "coding", inputTokens: 100, outputTokens: 20, totalTokens: 120, success: true });
    expect(store[defaultKey]).toBeUndefined();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// Flow 354 (L-11) — `cacheReadTokens` (a SUBSET of `inputTokens`) is billed
// at `estimateTaskCostUsd`'s cached-input discount, not the full input rate.
// "openai"/"gpt-5.6" is curated (`model-profile.ts`'s `CURATED_SEED`:
// priceInputPerMillion 5, priceOutputPerMillion 30; cached input at 0.1) so
// `loadModelProfiles` returns a real price on the FIRST read of a fresh
// `userConfigDir`, with no setup write needed.
test("recordTurnTaskCostBestEffort: cacheReadTokens is billed at the cached-input rate, not the full input rate", async () => {
  const dir = await mkdtemp(join(tmpdir(), "keryx-task-cost-cache-"));
  try {
    await recordTurnTaskCostBestEffort({
      providerId: "openai",
      modelId: "gpt-5.6",
      inputTokens: 1_000_000,
      outputTokens: 0,
      cacheReadTokens: 400_000,
      success: true,
      userConfigDir: dir,
    });
    const store = readTaskCostStore(dir);
    const key = taskCostKey("openai", "gpt-5.6", "default");
    expect(store[key]).toHaveLength(1);
    // 600k full-price tokens @ $5/M + 400k cached tokens @ $5/M * 10% = 3 + 0.2 = $3.20.
    // Treating every token as full price (the pre-fix behaviour) would be $5 — strictly more.
    expect(store[key]![0]!.costUsd).toBeCloseTo(3.2, 6);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// Flow 542 (review ARC-W3-F-011): a further openai account in THIS config dir
// is billed like its type. The account and its aliased curated profile live in
// `userConfigDir` only, so the type must be resolved there, not from the
// default auth.json.
test("recordTurnTaskCostBestEffort: a further openai account of userConfigDir gets the openai cached-input rate", async () => {
  const dir = await mkdtemp(join(tmpdir(), "keryx-task-cost-cache-account-"));
  try {
    const account = addProviderAccount("openai", {}, dir);
    await recordTurnTaskCostBestEffort({
      providerId: account,
      modelId: "gpt-5.6",
      inputTokens: 1_000_000,
      outputTokens: 0,
      cacheReadTokens: 400_000,
      success: true,
      userConfigDir: dir,
    });
    const store = readTaskCostStore(dir);
    const key = taskCostKey(account, "gpt-5.6", "default");
    expect(store[key]).toHaveLength(1);
    // Same price as the first account's row above: $3.20, never the full-rate $5.
    expect(store[key]![0]!.costUsd).toBeCloseTo(3.2, 6);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// Flow 542 (review ARC-R2-W8-F-001): the recorder prices a turn through the one
// estimate the busy footer uses. `loadModelProfiles` never throws on a real
// unreadable store (it answers {}), so this pins the estimate's DEFENSIVE catch
// only: if pricing throws anyway, the task is still recorded, just without a cost
// (TST-R3-W2-F-004).
test("recordTurnTaskCostBestEffort: pricing that throws records the task without a cost (the defensive catch)", async () => {
  const dir = await mkdtemp(join(tmpdir(), "keryx-task-cost-broken-profiles-"));
  const spy = spyOn(modelProfiles, "loadModelProfiles").mockImplementation(() => {
    throw new Error("profile store unreadable");
  });
  try {
    await recordTurnTaskCostBestEffort({
      providerId: "openai",
      modelId: "gpt-5.6",
      inputTokens: 100,
      outputTokens: 20,
      success: true,
      userConfigDir: dir,
    });
    const records = readTaskCostStore(dir)[taskCostKey("openai", "gpt-5.6", "default")];
    expect(records).toHaveLength(1);
    expect(records![0]).toMatchObject({ inputTokens: 100, outputTokens: 20, totalTokens: 120 });
    expect(records![0]!.costUsd).toBeUndefined();
  } finally {
    spy.mockRestore();
    await rm(dir, { recursive: true, force: true });
  }
});

// Review r1 (item 2): the 50% discount is OpenAI's own documented rate — a
// provider with no researched cached-input rate (curated "zai" has none here)
// bills its cacheReadTokens at the FULL input rate rather than fabricating a discount.
test("recordTurnTaskCostBestEffort: a provider without a researched cache rate bills cacheReadTokens at the full input rate", async () => {
  const dir = await mkdtemp(join(tmpdir(), "keryx-task-cost-cache-other-"));
  try {
    await setModelProfileField("other-prov", "m", { field: "priceInputPerMillion", value: 3 }, dir, () => 1000);
    await setModelProfileField("other-prov", "m", { field: "priceOutputPerMillion", value: 15 }, dir, () => 1000);
    await recordTurnTaskCostBestEffort({
      providerId: "other-prov",
      modelId: "m",
      inputTokens: 1_000_000,
      outputTokens: 0,
      cacheReadTokens: 400_000,
      success: true,
      userConfigDir: dir,
    });
    const store = readTaskCostStore(dir);
    const key = taskCostKey("other-prov", "m", "default");
    expect(store[key]).toHaveLength(1);
    expect(store[key]![0]!.costUsd).toBeCloseTo(3.0, 6);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// flow 387 T16 — Anthropic cache reads ~0.1x and 5-minute writes ~1.25x of the
// input rate; both are SUBSETS of inputTokens. curated "claude-sonnet-5": $2 in / $10 out.
test("recordTurnTaskCostBestEffort: Anthropic cache reads and writes are billed at their own multipliers", async () => {
  const dir = await mkdtemp(join(tmpdir(), "keryx-task-cost-cache-anthropic-"));
  try {
    await recordTurnTaskCostBestEffort({
      providerId: "anthropic",
      modelId: "claude-sonnet-5",
      inputTokens: 1205,
      outputTokens: 100,
      cacheReadTokens: 1000,
      cacheWriteTokens: 200,
      success: true,
      userConfigDir: dir,
    });
    const store = readTaskCostStore(dir);
    const key = taskCostKey("anthropic", "claude-sonnet-5", "default");
    expect(store[key]).toHaveLength(1);
    // 5 full @ $2/M + 1000 read @ $0.20/M + 200 write @ $2.50/M + 100 out @ $10/M
    // = (10 + 200 + 500 + 1000) / 1e6 = $0.00171. Naive all-full-price would be 0.00341.
    expect(store[key]![0]!.costUsd).toBeCloseTo(0.00171, 9);
    expect(store[key]![0]!.inputTokens).toBe(1205);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("recordTurnTaskCostBestEffort: Anthropic cache counts beyond inputTokens are clamped, never double counted", async () => {
  const dir = await mkdtemp(join(tmpdir(), "keryx-task-cost-cache-anthropic-clamp-"));
  try {
    await recordTurnTaskCostBestEffort({
      providerId: "anthropic",
      modelId: "claude-sonnet-5",
      inputTokens: 1000,
      outputTokens: 0,
      cacheReadTokens: 900,
      cacheWriteTokens: 500,
      success: true,
      userConfigDir: dir,
    });
    const store = readTaskCostStore(dir);
    const key = taskCostKey("anthropic", "claude-sonnet-5", "default");
    // 900 read @ 0.20 + 100 write (clamped) @ 2.50 = 180 + 250 = 430 / 1e6.
    expect(store[key]![0]!.costUsd).toBeCloseTo(0.00043, 9);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// The `input.category ?? "default"` fallback (`tui-shell.ts`) — an omitted
// category (routing off, a non-operator turn, every classifier stage
// refused) still records, under `"default"`, exactly as before this flow's
// `category` field existed.
test('recordTurnTaskCostBestEffort: an omitted category still falls back to "default"', async () => {
  const dir = await mkdtemp(join(tmpdir(), "keryx-task-cost-category-undef-"));
  try {
    await recordTurnTaskCostBestEffort({
      providerId: "scripted",
      modelId: "m",
      inputTokens: 100,
      outputTokens: 20,
      success: true,
      userConfigDir: dir,
    });
    const store = readTaskCostStore(dir);
    const key = taskCostKey("scripted", "m", "default");
    expect(store[key]).toHaveLength(1);
    expect(store[key]![0]).toMatchObject({ category: "default", inputTokens: 100, outputTokens: 20 });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// `/clear`|`/new` reset the session surface through `resetSessionSurface`, whose
// ONLY usage-side call is `resetUsage` — so a sink it forgets stays populated
// with the PREVIOUS session's numbers. The sidebar's `Usage` row
// (`sb-usage-v`) is driven by `chrome.setUsage` and nothing else, and had no
// reset at all: after `/clear` the header read `↑0 ↓0` and Context read
// `0 tokens` while the row below still showed the old session's `↑1.2K ↓34`,
// until the new session's first `onUsage` overwrote it.
//
// A plain `test`, not an `otuiTest`: the defect is a MISSING CALL, so recording
// sinks on the real wrapper prove it — a rendered frame would only prove it
// again, more slowly.
test("G-1b: resetUsage zeroes ALL THREE sinks, including the sidebar Usage row", () => {
  const sinks = {
    header: [] as string[],
    context: [] as number[],
    usage: [] as Array<[number, number]>,
  };
  const io = attachUsageIo({ write: () => {} }, {
    setHeaderMeta: (text) => sinks.header.push(text),
    setContextTotal: (total) => sinks.context.push(total),
    setUsage: (input, output) => sinks.usage.push([input, output]),
  });

  io.onUsage?.({ inputTokens: 1200, outputTokens: 34 });
  // The row really was painted — otherwise the assertion below would pass on a
  // sink nothing ever wrote to.
  expect(sinks.usage).toEqual([[1200, 34]]);

  io.resetUsage();
  expect(sinks.header.at(-1)).toBe("↑0 ↓0");
  expect(sinks.context.at(-1)).toBe(0);
  // BOUNDARY: without the `chrome.setUsage?.(0, 0)` call this stays
  // `[[1200, 34]]` — exactly the stale row this test exists to catch.
  expect(sinks.usage.at(-1)).toEqual([0, 0]);
  // And the counter itself restarted: the next report is the NEW session's.
  io.onUsage?.({ inputTokens: 7, outputTokens: 3 });
  expect(sinks.usage.at(-1)).toEqual([7, 3]);
});

otuiTest("ScrollBox transcript renders appended content (headless)", async () => {
  const otui = requireOtui();
  const { renderer, flush, captureCharFrame } = await otui.testing.createTestRenderer({ width: 60, height: 10 });
  const scroll = new otui.core.ScrollBoxRenderable(renderer, {
    id: "transcript",
    flexGrow: 1,
    scrollY: true,
    stickyScroll: true,
    stickyStart: "bottom",
    contentOptions: { flexDirection: "column" },
  });
  renderer.root.add(scroll);
  scroll.content.add(new otui.core.TextRenderable(renderer, { id: "line", content: "hello scrollbox" }));
  await flush();
  expect(captureCharFrame()).toContain("hello scrollbox");
  renderer.destroy();
});

otuiTest("content survives a terminal resize (headless)", async () => {
  const otui = requireOtui();
  const { renderer, flush, captureCharFrame, resize } = await otui.testing.createTestRenderer({ width: 60, height: 10 });
  const box = new otui.core.BoxRenderable(renderer, { id: "b", flexGrow: 1, flexDirection: "column" });
  renderer.root.add(box);
  box.add(new otui.core.TextRenderable(renderer, { id: "t", content: "resize me" }));
  await flush();
  expect(captureCharFrame()).toContain("resize me");
  resize(40, 8);
  await flush();
  expect(captureCharFrame()).toContain("resize me"); // survives the resize
  renderer.destroy();
});

otuiTest("OpenTUI Input accepts typed keys (composer primitive)", async () => {
  const otui = requireOtui();
  const { renderer, mockInput } = await otui.testing.createTestRenderer({ width: 70, height: 4 });
  const input = new otui.core.InputRenderable(renderer, { id: "prompt" });
  renderer.root.add(input);
  input.focus();
  await mockInput.pressKeys(["h", "i"]);
  expect(input.value).toBe("hi");
  renderer.destroy();
});

// ===========================================================================
// Flow 109 — collapsible transcript blocks: nav mode, code/diff frames, layout
// ===========================================================================
//
// These drive the SHELL'S OWN objects, not replicas: the real
// `createBlockRegistry` + `createBlockView` + `createBlockNavController`,
// subscribed through the real `onKeypress` wrapper (the same private-keypress
// path `launchTuiAgentShell` uses), inside a layout that mirrors the shell's
// (scrollbox transcript → `/`-menu → composer → footer). `launchTuiAgentShell`
// itself needs a TTY and a provider, so it can never be entered headlessly; the
// nav controller was extracted in T5 precisely so everything below its wiring
// line is reachable here.
//
// `@opentui/core` types are only ever reached STRUCTURALLY, via `loadOpenTui`'s
// inferred return type. A top-level type-only import of the package would trip
// the optional-dependency guard in `src/capability/no-optional-imports`.
// That guard is a regex over file TEXT, so it cannot tell code from prose: do
// not spell the forbidden `import … from "<the package>"` form out in a comment
// here either, or this file fails the guard while containing no such import.

type OtuiBundle = NonNullable<Awaited<ReturnType<typeof loadOpenTui>>>;
type TestSetup = Awaited<ReturnType<OtuiBundle["testing"]["createTestRenderer"]>>;
type SpanFrame = ReturnType<TestSetup["captureSpans"]>;

/** The rendered line containing `needle`, or "" — used to pin per-line markers. */
function lineWith(frame: string, needle: string): string {
  return frame.split("\n").find((line) => line.includes(needle)) ?? "";
}

/**
 * OpenTUI's stdin parser holds a lone `\x1b` in its pending buffer for
 * `DEFAULT_TIMEOUT_MS` (20ms on the real clock, `chunk-*.js` → `reconcileTimeoutState`)
 * to tell a bare Esc apart from the START of an escape sequence. `flush()` only
 * awaits a render frame, not wall time, so a `pressEscape()` + `flush()` pair sees
 * nothing at all. Real terminals pay exactly the same 20ms, so waiting it out is a
 * harness timing accommodation — NOT a product workaround.
 */
const ESC_PARSER_TIMEOUT_MS = 20;

async function pressEscapeAndSettle(h: {
  mockInput: TestSetup["mockInput"];
  flush: TestSetup["flush"];
}): Promise<void> {
  h.mockInput.pressEscape();
  await new Promise((resolve) => setTimeout(resolve, ESC_PARSER_TIMEOUT_MS * 3));
  await h.flush();
}

/** The rendered lines, trailing blank rows dropped. */
function nonEmptyLines(frame: string): string[] {
  const lines = frame.split("\n").map((line) => line.trimEnd());
  while (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  return lines;
}

/** The foreground color (as `[r,g,b,a]`) of the span carrying `needle`. */
function fgOf(frame: SpanFrame, needle: string): [number, number, number, number] | undefined {
  for (const line of frame.lines) {
    const span = line.spans.find((s) => s.text.includes(needle));
    if (span !== undefined) {
      return span.fg.toInts();
    }
  }
  return undefined;
}

/**
 * Mount the shell's block wiring headlessly. `schedule` runs inline so the
 * controller's post-layout scroll re-assert is deterministic instead of racing a
 * `setTimeout`; every other port is the real renderable the shell passes.
 *
 * `add` is NOT a replica any more (T6/F3): it is the shell's own `addBlock`
 * composition — the real `createBlockMount` plus `nav.paint` — so a regression
 * in register → mount → paint fails here.
 */
async function mountBlockHarness(
  otui: OtuiBundle,
  opts: { width?: number; height?: number; filler?: number; core?: OtuiBundle["core"] } = {},
): Promise<
  TestSetup & {
    scroll: InstanceType<OtuiBundle["core"]["ScrollBoxRenderable"]>;
    textarea: InstanceType<OtuiBundle["core"]["TextareaRenderable"]>;
    menu: InstanceType<OtuiBundle["core"]["SelectRenderable"]>;
    registry: ReturnType<typeof createBlockRegistry>;
    nav: ReturnType<typeof createBlockNavController>;
    add: (input: { kind: string; summary: string; fullText: string }) => string;
    addBlock: BlockSink;
    copied: string[];
    toasts: string[];
    state: { menuNav: boolean; overlay: boolean; composerFocusCalls: number };
    destroy: () => void;
  }
> {
  const setup = await otui.testing.createTestRenderer({ width: opts.width ?? 80, height: opts.height ?? 24 });
  const { renderer } = setup;
  const main = new otui.core.BoxRenderable(renderer, { id: "main", flexGrow: 1, flexDirection: "column" });
  renderer.root.add(main);
  const scroll = new otui.core.ScrollBoxRenderable(renderer, {
    id: "transcript",
    flexGrow: 1,
    minHeight: 0,
    scrollY: true,
    stickyScroll: true,
    stickyStart: "bottom",
    contentOptions: { flexDirection: "column" },
  });
  main.add(scroll);
  for (let i = 0; i < (opts.filler ?? 0); i++) {
    scroll.content.add(new otui.core.TextRenderable(renderer, { id: `filler${i}`, content: `filler line ${i}` }));
  }
  const menu = new otui.core.SelectRenderable(renderer, {
    id: "menu",
    width: 40,
    height: 4,
    visible: false,
    options: commandsForMode("agent"),
  });
  main.add(menu);
  const composer = new otui.core.BoxRenderable(renderer, {
    id: "composer",
    flexShrink: 0,
    borderStyle: "rounded",
    border: true,
    paddingLeft: 1,
    paddingRight: 1,
  });
  const textarea = new otui.core.TextareaRenderable(renderer, {
    id: "prompt",
    placeholder: "ask keryx",
    wrapMode: "word",
    minHeight: COMPOSER_MIN_ROWS,
    maxHeight: COMPOSER_MAX_ROWS,
    height: COMPOSER_MIN_ROWS,
    width: "100%",
  });
  composer.add(textarea);
  main.add(composer);
  const footer = new otui.core.BoxRenderable(renderer, { id: "footer", flexShrink: 0, flexDirection: "row" });
  footer.add(new otui.core.TextRenderable(renderer, { id: "footer-left", content: "ctrl+o blocks" }));
  main.add(footer);
  textarea.focus();

  const registry = createBlockRegistry();
  // `opts.core` lets a test hand the block views an INSTRUMENTED core (counting
  // wrappers around the real classes) while the surrounding chrome above still
  // uses the genuine one.
  const mount = createBlockMount(opts.core ?? otui.core, renderer, scroll.content, registry);
  const copied: string[] = [];
  const toasts: string[] = [];
  const state = { menuNav: false, overlay: false, composerFocusCalls: 0 };
  const nav = createBlockNavController({
    registry,
    view: (id) => mount.view(id),
    scroll,
    // The shell's own guard expression: `(menu.visible && menuNav) || overlayActive()`.
    isBlocked: () => (menu.visible && state.menuNav) || state.overlay,
    focusComposer: () => {
      state.composerFocusCalls += 1;
      textarea.focus();
    },
    blurComposer: () => textarea.blur(),
    copyText: (text) => {
      copied.push(text);
    },
    toast: (message) => {
      toasts.push(message);
    },
    schedule: (run) => run(),
  });
  const unsubscribe = onKeypress(renderer, nav.handleKey);
  // The shell's own `addBlock` (tui-shell.ts): mount, then paint through nav.
  const addBlock: BlockSink = (input, options = {}) => {
    const id = mount.add(input, options);
    nav.paint(id);
    return id;
  };
  const add = (input: { kind: string; summary: string; fullText: string }): string =>
    addBlock({ ...input, lineCount: input.fullText.split("\n").length }, { hint: "ctrl+o" });

  return {
    ...setup,
    scroll,
    textarea,
    menu,
    registry,
    nav,
    add,
    addBlock,
    copied,
    toasts,
    state,
    destroy: () => {
      unsubscribe();
      renderer.destroy();
    },
  };
}

otuiTest("AC1: the REAL io wiring retains a tool result's full output (headless, through runAgentTurn)", async () => {
  const otui = requireOtui();
  // The shipped path end to end: `createTuiAgentIo` + `attachBlockIo` + the real
  // `createBlockMount`, driven by `runAgentTurn`. No hand-written IO handlers —
  // a wrong field / wrong lineCount / missing fullText in `attachBlockIo` fails
  // here (T6/F3: the previous proof went through a harness replica).
  const root = await mkdtemp(join(tmpdir(), "keryx-tui-blocks-"));
  const body = ["line one", "line two", "line three", "line four"].join("\n");
  await writeFile(join(root, "notes.txt"), body, "utf8");

  const h = await mountBlockHarness(otui, { width: 80, height: 24 });
  const io = createTuiAgentIo(otui.core, h.renderer, h.scroll.content);
  const chrome = { reasoning: 0, calls: 0, results: 0 };
  attachBlockIo(io, h.addBlock, {
    onReasoningStart: () => {
      chrome.reasoning += 1;
    },
    onToolCall: () => {
      chrome.calls += 1;
    },
    onToolResult: () => {
      chrome.results += 1;
    },
  });

  const provider = scriptedProvider([
    [
      { kind: "reasoning_delta", text: "step one\nstep two" },
      { kind: "tool_call_start", toolCallId: "c1", toolName: "read_file" },
      { kind: "tool_call_end", toolCallId: "c1", input: '{"path":"notes.txt"}' },
      { kind: "model_end" },
    ],
    [{ kind: "text_delta", text: "done" }, { kind: "model_end" }],
  ]);
  const deps: AgentDeps = {
    provider,
    providerId: "scripted",
    modelId: "m",
    tools: builtinReadOnlyTools(root),
    systemInstruction: "sys",
    idSeq: fixedIdSeq(),
  };

  await runAgentTurn(io, deps, [], "read the notes");
  await h.flush();

  const blocks = h.registry.list();
  const output = blocks.find((b) => b.kind === "output");
  const call = blocks.find((b) => b.kind === "tool");
  expect(output).toBeDefined();
  expect(call).toBeDefined();
  if (output === undefined || call === undefined) {
    throw new Error(`no tool blocks registered: ${blocks.map((b) => b.kind).join(",")}`);
  }

  // AC1: the payload the shell used to DISCARD is recoverable after render.
  expect(h.registry.bodyText(output.id)).toBe(body);
  expect(output.lineCount).toBe(4);
  expect(output.summary).toContain("line one"); // collapsed header keeps the preview
  expect(output.collapsed).toBe(true);
  expect(h.registry.bodyText(call.id)).toBe('{"path":"notes.txt"}'); // raw input json
  expect(chrome).toEqual({ reasoning: 1, calls: 1, results: 1 }); // shell chrome still ran

  // …and expanding it through the real nav path paints the retained text.
  h.nav.setCollapsed(output.id, false);
  await h.flush();
  expect(h.captureCharFrame()).toContain("line four");
  h.destroy();
  await rm(root, { recursive: true, force: true });
});

otuiTest("AC3: Ctrl+O enters block-nav, ↑/↓ move focus, Enter expands, y copies, Esc restores the composer", async () => {
  const otui = requireOtui();
  const h = await mountBlockHarness(otui, { width: 80, height: 24 });
  h.add({ kind: "thought", summary: "alpha-summary", fullText: "ALPHA-BODY" });
  const beta = h.add({ kind: "tool", summary: "beta-summary", fullText: "BETA-BODY" });
  h.add({ kind: "output", summary: "gamma-summary", fullText: "GAMMA-BODY" });
  await h.flush();

  const idle = h.captureCharFrame();
  expect(idle).toContain("▸ tool"); // every block starts collapsed
  expect(idle).toContain("beta-summary");
  expect(idle).not.toContain("❯"); // no focus marker outside nav mode
  expect(h.nav.active()).toBe(false);
  expect(h.textarea.focused).toBe(true);

  // Ctrl+O — enter nav mode.
  h.mockInput.pressKey("o", { ctrl: true });
  await h.flush();
  const navFrame = h.captureCharFrame();
  expect(h.nav.active()).toBe(true);
  expect(navFrame).not.toBe(idle); // the rendered frame changed
  expect(h.registry.focused()?.summary).toBe("gamma-summary"); // newest block focused
  expect(lineWith(navFrame, "gamma-summary")).toContain("❯");
  expect(h.textarea.focused).toBe(false); // composer lost focus

  // ↑ moves focus to the previous block, ↓ back to the newest.
  h.mockInput.pressArrow("up");
  await h.flush();
  expect(h.registry.focused()?.id).toBe(beta);
  expect(lineWith(h.captureCharFrame(), "beta-summary")).toContain("❯");
  expect(lineWith(h.captureCharFrame(), "gamma-summary")).not.toContain("❯");

  h.mockInput.pressArrow("down");
  await h.flush();
  expect(h.registry.focused()?.summary).toBe("gamma-summary");
  h.mockInput.pressArrow("up");
  await h.flush();
  expect(h.registry.focused()?.id).toBe(beta);

  // Enter toggles the FOCUSED block only.
  h.mockInput.pressEnter();
  await h.flush();
  const expanded = h.captureCharFrame();
  expect(h.registry.get(beta)?.collapsed).toBe(false);
  expect(expanded).toContain("BETA-BODY"); // body rendered
  expect(expanded).toContain("▾ tool"); // expanded marker
  expect(expanded).toContain("▸ thought"); // AC2: the others stayed collapsed
  expect(expanded).not.toContain("ALPHA-BODY");

  // Space toggles it back (the second binding).
  h.mockInput.pressKey(" ");
  await h.flush();
  expect(h.registry.get(beta)?.collapsed).toBe(true);
  expect(h.captureCharFrame()).not.toContain("BETA-BODY");

  // `y` copies the focused block's retained text (AC6).
  h.mockInput.pressKey("y");
  await h.flush();
  expect(h.copied).toEqual(["BETA-BODY"]);
  expect(h.toasts).toContain("Copied to clipboard");

  // Esc exits and hands the keyboard back to the composer.
  await pressEscapeAndSettle(h);
  expect(h.nav.active()).toBe(false);
  expect(h.textarea.focused).toBe(true);
  expect(h.captureCharFrame()).not.toContain("❯");
  h.destroy();
});

otuiTest("block-nav ↑ scrolls an off-screen focused block into view", async () => {
  const otui = requireOtui();
  const h = await mountBlockHarness(otui, { width: 70, height: 10 });
  const first = h.add({ kind: "output", summary: "FIRST-BLOCK", fullText: "one" });
  for (let i = 0; i < 12; i++) {
    h.add({ kind: "output", summary: `later-${i}`, fullText: "x" });
  }
  await h.flush();
  h.scroll.stickyScroll = false;
  h.scroll.scrollTop = h.scroll.scrollHeight;
  await h.flush();
  expect(h.captureCharFrame()).not.toContain("FIRST-BLOCK");

  h.nav.enter();
  await h.flush();
  for (let i = 0; i < 12; i++) {
    h.mockInput.pressArrow("up");
    await h.flush();
  }
  expect(h.registry.focused()?.id).toBe(first);
  expect(lineWith(h.captureCharFrame(), "FIRST-BLOCK")).toContain("❯");
  h.destroy();
});

// --- repaint cost (the flow-109 review finding deferred out of its fix pass) --
//
// The finding: `render()` rebuilt the body on EVERY paint and `moveFocus` painted
// every block, so one `↑`/`↓` destroyed and rebuilt the renderables of — and
// re-parsed up to `MAX_BODY_LINES` of markdown for — every expanded block.
// Counting renderable construction and diff colouring measures exactly that: the
// blocks are given a DIFF payload, and `green` is only ever reached from
// `diffChunks`, never from the header, so a re-parse cannot hide.

/** The real core with renderable construction + diff colouring counted. */
function countingCore(otui: OtuiBundle): {
  core: OtuiBundle["core"];
  counts: { boxes: number; texts: number; greens: number };
} {
  const counts = { boxes: 0, texts: 0, greens: 0 };
  class CountingBox extends otui.core.BoxRenderable {
    constructor(...args: ConstructorParameters<OtuiBundle["core"]["BoxRenderable"]>) {
      super(...args);
      counts.boxes += 1;
    }
  }
  class CountingText extends otui.core.TextRenderable {
    constructor(...args: ConstructorParameters<OtuiBundle["core"]["TextRenderable"]>) {
      super(...args);
      counts.texts += 1;
    }
  }
  const core = {
    ...otui.core,
    BoxRenderable: CountingBox,
    TextRenderable: CountingText,
    green: (text: Parameters<OtuiBundle["core"]["green"]>[0]) => {
      counts.greens += 1;
      return otui.core.green(text);
    },
  } as unknown as OtuiBundle["core"];
  return { core, counts };
}

const DIFF_BODY = ["@@ -1,2 +1,2 @@", "-old line", "+new line one", "+new line two"].join("\n");

otuiTest("entering nav mode and moving focus repaint the highlight WITHOUT rebuilding any expanded body", async () => {
  const otui = requireOtui();
  const { core, counts } = countingCore(otui);
  const h = await mountBlockHarness(otui, { width: 80, height: 24, core });
  const first = h.add({ kind: "output", summary: "first-summary", fullText: DIFF_BODY });
  const second = h.add({ kind: "output", summary: "second-summary", fullText: DIFF_BODY });
  h.nav.setCollapsed(first, false);
  h.nav.setCollapsed(second, false);
  await h.flush();
  expect(h.captureCharFrame()).toContain("+new line one"); // both bodies really are expanded
  const mounted = { ...counts };
  expect(mounted.texts).toBeGreaterThan(0); // the expanded payloads were mounted once

  // Ctrl+O paints every block (the focus highlight has to appear somewhere) —
  // headers only: no renderable is built and no body is re-parsed.
  h.mockInput.pressKey("o", { ctrl: true });
  await h.flush();
  expect(counts).toEqual(mounted);
  expect(lineWith(h.captureCharFrame(), "second-summary")).toContain("❯");

  // …and neither does a run of focus moves over two expanded blocks.
  for (const direction of ["up", "down", "up", "down"] as const) {
    h.mockInput.pressArrow(direction);
    await h.flush();
  }
  expect(counts).toEqual(mounted);

  // The highlight still moved for real, and both bodies are still on screen —
  // so the counters above are not just measuring a repaint that never happened.
  expect(h.registry.focused()?.id).toBe(second);
  expect(lineWith(h.captureCharFrame(), "second-summary")).toContain("❯");
  expect(lineWith(h.captureCharFrame(), "first-summary")).not.toContain("❯");
  expect(h.captureCharFrame()).toContain("+new line one");

  // A collapse → expand cycle DOES rebuild — exactly one frame and one text child
  // for the one block that changed, not for both.
  h.mockInput.pressEnter();
  await h.flush();
  expect(h.registry.get(second)?.collapsed).toBe(true);
  expect(counts.boxes).toBe(mounted.boxes);
  h.mockInput.pressEnter();
  await h.flush();
  expect(h.registry.get(second)?.collapsed).toBe(false);
  expect(counts.boxes).toBe(mounted.boxes + 1);
  expect(counts.texts).toBe(mounted.texts + 1);
  h.destroy();
});

otuiTest("flow406: collapsed help previews eight commands and expands the full list", async () => {
  const otui = requireOtui();
  const { renderer, flush, captureCharFrame } = await otui.testing.createTestRenderer({ width: 80, height: 30 });
  const transcript = new otui.core.BoxRenderable(renderer, { id: "help-transcript", flexGrow: 1, flexDirection: "column" });
  renderer.root.add(transcript);
  const commands = Array.from({ length: 12 }, (_, i) => `/command-${i + 1}`);
  const state: BlockState = {
    id: "help-preview", kind: "output", summary: "Available commands",
    fullText: commands.join("\n"), lineCount: 12, collapsed: true,
    retained: true, truncated: false,
  };
  const view = createBlockView(otui.core, renderer, transcript, state, {
    collapsedPreview: commands.slice(0, 8).join("\n"), maxLines: 500,
  });
  view.render(state);
  await flush();
  expect(captureCharFrame()).toContain("/command-8");
  expect(captureCharFrame()).not.toContain("/command-9");
  view.render({ ...state, collapsed: false });
  await flush();
  expect(captureCharFrame()).toContain("/command-12");
  view.render(state);
  await flush();
  expect(captureCharFrame()).not.toContain("/command-9");
  view.destroy();
  renderer.destroy();
});

otuiTest("a repaint whose body text CHANGED (an eviction) repaints in place, keeping the mounted renderables", async () => {
  const otui = requireOtui();
  const { core, counts } = countingCore(otui);
  const { renderer, flush, captureCharFrame } = await otui.testing.createTestRenderer({ width: 80, height: 12 });
  const transcript = new otui.core.BoxRenderable(renderer, { id: "transcript", flexGrow: 1, flexDirection: "column" });
  renderer.root.add(transcript);
  const state: BlockState = {
    id: "blk1",
    kind: "output",
    summary: "s",
    fullText: DIFF_BODY,
    lineCount: 4,
    collapsed: false,
    retained: true,
    truncated: false,
  };
  const view = createBlockView(core, renderer, transcript, state, { hint: "ctrl+o" });

  view.render(state, { body: DIFF_BODY });
  await flush();
  expect(captureCharFrame()).toContain("+new line one");
  const built = { ...counts };

  // Same text again — the cheap path: nothing built, nothing re-coloured.
  view.render(state, { body: DIFF_BODY });
  await flush();
  expect(counts).toEqual(built);

  // Retention drops the payload: the marker must replace it, and the SAME frame
  // and text renderable carry it (a content swap, not a rebuild).
  view.render({ ...state, retained: false, fullText: undefined }, { body: EVICTED_BLOCK_TEXT });
  await flush();
  expect(counts.boxes).toBe(built.boxes);
  expect(counts.texts).toBe(built.texts);
  expect(captureCharFrame()).toContain(EVICTED_BLOCK_TEXT);
  expect(captureCharFrame()).not.toContain("+new line one");
  view.destroy();
  renderer.destroy();
});

otuiTest("AC4: nav keys stay inert while the /-menu or an overlay owns the keyboard, and a turn ending mid-nav keeps focus", async () => {
  const otui = requireOtui();
  const h = await mountBlockHarness(otui, { width: 80, height: 24 });
  h.add({ kind: "tool", summary: "first-summary", fullText: "FIRST-BODY" });
  h.add({ kind: "output", summary: "second-summary", fullText: "SECOND-BODY" });
  await h.flush();

  // (a) the `/` dropdown is open in nav state — Ctrl+O must not fire.
  h.menu.visible = true;
  h.state.menuNav = true;
  await h.flush();
  const blockedFrame = h.captureCharFrame();
  h.mockInput.pressKey("o", { ctrl: true });
  await h.flush();
  expect(h.nav.active()).toBe(false);
  expect(h.captureCharFrame()).toBe(blockedFrame);
  h.menu.visible = false;
  h.state.menuNav = false;

  // (b) a picker/approval overlay is up — same.
  h.state.overlay = true;
  h.mockInput.pressKey("o", { ctrl: true });
  await h.flush();
  expect(h.nav.active()).toBe(false);
  h.state.overlay = false;

  // (c) nav mode is entered, then a turn completes underneath it.
  h.mockInput.pressKey("o", { ctrl: true });
  await h.flush();
  expect(h.nav.active()).toBe(true);
  const focusedId = h.registry.focused()?.id ?? "";
  const focusCalls = h.state.composerFocusCalls;

  // The shell's turn-end refocus + a late tool-result block arriving.
  h.nav.restoreComposerFocus();
  h.add({ kind: "output", summary: "late-summary", fullText: "LATE-BODY" });
  await h.flush();
  expect(h.state.composerFocusCalls).toBe(focusCalls); // focus NOT yanked back
  expect(h.textarea.focused).toBe(false);
  expect(h.nav.active()).toBe(true);
  expect(h.registry.focused()?.id).toBe(focusedId); // and focus did not move

  // Keys still reach nav mode after the turn ended.
  h.mockInput.pressEnter();
  await h.flush();
  expect(h.registry.get(focusedId)?.collapsed).toBe(false);

  // Once nav mode exits, the same turn-end path DOES refocus the composer.
  await pressEscapeAndSettle(h);
  h.nav.restoreComposerFocus();
  expect(h.state.composerFocusCalls).toBeGreaterThan(focusCalls);
  expect(h.textarea.focused).toBe(true);
  h.destroy();
});

otuiTest("flow 487 AC4: Escape aborts the Agent provider and a new foreground turn can reply", async () => {
  const otui = requireOtui();
  const setup = await otui.testing.createTestRenderer({ width: 90, height: 24 });
  const chrome = await createShellChrome(otui.core, setup.renderer, {
    title: "keryx · agent",
    status: "scripted/m",
    footerHint: "/ commands",
    placeholder: "ask keryx",
    commands: commandsForMode("agent"),
  });
  const io = createTuiAgentIo(otui.core, setup.renderer, chrome.transcript);
  const foreground = createForegroundOperationOwner();
  chrome.onEscapeInterrupt(() => foreground.cancel("interrupted by Escape"));
  const started = Promise.withResolvers<AbortSignal | undefined>();
  const release = Promise.withResolvers<void>();
  const next = scriptedProvider([[{ kind: "text_delta", text: "Fresh agent reply" }, { kind: "model_end" }]]);
  const deps: AgentDeps = {
    provider: {
      describe: next.describe,
      stream(request, opts) {
        if (request.messages.at(-1)?.content !== "Slow question") return next.stream(request, opts);
        const aborted = new Promise<void>((resolve) => {
          if (opts.signal?.aborted) resolve();
          else opts.signal?.addEventListener("abort", () => resolve(), { once: true });
        });
        started.resolve(opts.signal);
        return (async function* (): AsyncGenerator<NormalizedEvent> {
          await Promise.race([aborted, release.promise]);
          yield { sequence: 0, attemptId: opts.attemptId, kind: "model_end" };
        })();
      },
    },
    providerId: "scripted",
    modelId: "m",
    tools: [],
    systemInstruction: "sys",
    idSeq: fixedIdSeq(),
  };
  const history: NormalizedMessage[] = [];
  const operation = foreground.begin();
  const pending = runAgentTurn(io, deps, history, "Slow question", { signal: foreground.signal })
    .finally(() => foreground.settle(operation));
  try {
    const firstSignal = await started.promise;
    expect(firstSignal?.aborted).toBe(false);
    await pressEscapeAndSettle(setup);
    expect(firstSignal?.aborted).toBe(true);
    await pending;
    expect(foreground.isActive).toBe(false);

    const followUp = foreground.begin();
    await runAgentTurn(io, deps, history, "Next question", { signal: foreground.signal })
      .finally(() => foreground.settle(followUp));
    await setup.flush();
    expect(setup.captureCharFrame()).toContain("Fresh agent reply");
  } finally {
    release.resolve();
    await pending;
    chrome.destroy();
    setup.renderer.destroy();
  }
});

otuiTest("AC5: a ```ts fence renders as a framed block whose header carries the language tag (headless)", async () => {
  const otui = requireOtui();
  const { renderer, flush, captureCharFrame } = await otui.testing.createTestRenderer({ width: 80, height: 20 });
  const transcript = new otui.core.BoxRenderable(renderer, { id: "transcript", flexGrow: 1, flexDirection: "column" });
  renderer.root.add(transcript);
  const io = createTuiAgentIo(otui.core, renderer, transcript);
  const provider = scriptedProvider([
    [
      { kind: "text_delta", text: "Try this:\n```ts\nconst a = 1;\nexport default a;\n```\ndone" },
      { kind: "model_end" },
    ],
  ]);
  const deps: AgentDeps = {
    provider,
    providerId: "scripted",
    modelId: "m",
    tools: builtinReadOnlyTools(tmpdir()),
    systemInstruction: "sys",
    idSeq: fixedIdSeq(),
  };

  await runAgentTurn(io, deps, [], "code please");
  await flush();
  const frame = captureCharFrame();
  expect(frame).toContain("ts · 2 lines"); // language tag + line count in the frame header
  expect(frame).toContain("const a = 1;"); // fenced body rendered
  expect(frame).toContain("Try this:"); // surrounding prose still rendered
  expect(frame).not.toContain("```"); // fence lines consumed, never printed
  renderer.destroy();
});

otuiTest("AC7: diff add/del/hunk lines get distinct span colors and a bullet list is not misread as a diff", async () => {
  const otui = requireOtui();
  const h = await mountBlockHarness(otui, { width: 80, height: 24 });
  const diff = h.add({
    kind: "output",
    summary: "diff-summary",
    fullText: "@@ -1,3 +1,3 @@\n-removed line\n+added line\n kept line",
  });
  const bullets = h.add({ kind: "output", summary: "list-summary", fullText: "- first bullet\n- second bullet" });
  h.nav.setCollapsed(diff, false);
  h.nav.setCollapsed(bullets, false);
  await h.flush();

  const spans = h.captureSpans();
  const add = fgOf(spans, "+added line");
  const del = fgOf(spans, "-removed line");
  const hunk = fgOf(spans, "@@ -1,3 +1,3 @@");
  const bullet = fgOf(spans, "first bullet");
  expect(add).toBeDefined();
  expect(del).toBeDefined();
  expect(hunk).toBeDefined();
  expect(bullet).toBeDefined();
  if (add === undefined || del === undefined || hunk === undefined || bullet === undefined) {
    throw new Error("diff lines were not rendered");
  }

  // Green dominates an addition and red a deletion. The hunk color is derived
  // from the current theme, so its contract is semantic separation rather than
  // a fixed cyan channel ordering. Asserted on the actual foreground color,
  // not on a substring: a plain-text check would pass with no styling at all.
  expect(add[1]).toBeGreaterThan(add[0]);
  expect(add[1]).toBeGreaterThan(add[2]);
  expect(del[0]).toBeGreaterThan(del[1]);
  expect(del[0]).toBeGreaterThan(del[2]);
  expect(add).not.toEqual(del);
  expect(add).not.toEqual(hunk);
  expect(del).not.toEqual(hunk);

  // AC7 negative: `- ` bullets render as markdown bullets, never as deletions.
  expect(h.captureCharFrame()).toContain("• first bullet");
  expect(h.captureCharFrame()).not.toContain("- first bullet");
  expect(bullet).not.toEqual(del);
  h.destroy();
});

otuiTest("AC11: expanding a large block then resizing never pushes the composer or footer off-screen (flow-075 regression)", async () => {
  const otui = requireOtui();
  const h = await mountBlockHarness(otui, { width: 80, height: 20 });
  const big = h.add({
    kind: "output",
    summary: "big-summary",
    fullText: Array.from({ length: 120 }, (_, i) => `payload line ${i}`).join("\n"),
  });
  h.textarea.setText("draft prompt");
  h.nav.setCollapsed(big, false);
  await h.flush();
  // The block really expanded. Sticky-bottom shows its TAIL: before flow 115 the
  // frame was squeezed to the viewport height and stuck on `payload line 0`,
  // which is exactly the mis-measurement this suite now forbids.
  expect(h.captureCharFrame()).toContain("payload line 119");

  for (const [width, height] of [
    [80, 20],
    [50, 12],
    [120, 30],
    [40, 8],
  ] as const) {
    h.resize(width, height);
    await h.flush();
    const at = `${width}x${height}`;
    const frame = h.captureCharFrame();
    const lines = nonEmptyLines(frame);

    // THE flow-075 guarantee: a 120-line expanded block does not shove the chrome
    // out of the viewport. The footer is the last row, and the composer's rounded
    // box occupies exactly the three rows directly above it.
    expect(`${at}: ${lines[lines.length - 1]?.includes("ctrl+o blocks")}`).toBe(`${at}: true`);
    expect(`${at}: ${lines[lines.length - 2]?.startsWith("╰")}`).toBe(`${at}: true`);
    expect(`${at}: ${lines[lines.length - 4]?.startsWith("╭")}`).toBe(`${at}: true`);
    // The composer keeps its draft across every resize.
    expect(`${at}: ${h.textarea.plainText}`).toBe(`${at}: draft prompt`);

    // The draft renders at EVERY offset. Flow 109 had to carve out
    // `scrollTop === 2`, where a bordered child bled its bottom border over the
    // composer's interior row and swallowed the draft. Flow 115 found the cause:
    // the block frames carried `alignSelf: "flex-start"`, which stops a box
    // measuring its intrinsic height — the bleed was OUR layout, not an upstream
    // defect. The carve-out is gone; the ban is enforced by
    // `src/capability/tui-layout.test.ts`.
    expect(`${at}: ${frame.includes("draft prompt")}`).toBe(`${at}: true`);
  }
  h.destroy();
});

otuiTest("alignSelf — not @opentui/core — is what overdraws the composer at scrollTop===2 (flow 115 root cause)", async () => {
  const otui = requireOtui();
  // Flow 109 recorded this as an UPSTREAM defect ("a bordered child in a
  // ScrollBox bleeds its bottom border over the composer at exactly scrollTop
  // 2") and carved it out of the AC11 assertion above. Flow 115 re-ran the same
  // pure-primitive repro with one option changed and found the real cause: the
  // frames carried `alignSelf: "flex-start"`, which makes a node stop measuring
  // its intrinsic height, collapse to the viewport and paint outside its own
  // box. Swap the hug for `maxWidth` and the bleed disappears at every offset.
  //
  // The test now pins BOTH arms, so neither the diagnosis nor the fix can be
  // quietly lost: `alignSelf` still reproduces the bleed, `maxWidth` never does.
  const observed: Record<number, boolean> = {};
  const withMaxWidth: Record<number, boolean> = {};
  for (const [headerLines, hug] of [0, 1, 2, 3].flatMap((n) =>
    (["alignSelf", "maxWidth"] as const).map((h) => [n, h] as const),
  )) {
    const { renderer, flush, captureCharFrame, resize } = await otui.testing.createTestRenderer({
      width: 80,
      height: 20,
    });
    const main = new otui.core.BoxRenderable(renderer, { id: "main", flexGrow: 1, flexDirection: "column" });
    renderer.root.add(main);
    const scroll = new otui.core.ScrollBoxRenderable(renderer, {
      id: "transcript",
      flexGrow: 1,
      minHeight: 0,
      scrollY: true,
      stickyScroll: true,
      stickyStart: "bottom",
      contentOptions: { flexDirection: "column" },
    });
    main.add(scroll);
    const composer = new otui.core.BoxRenderable(renderer, {
      id: "composer",
      flexShrink: 0,
      borderStyle: "rounded",
      border: true,
      paddingLeft: 1,
      paddingRight: 1,
    });
    const textarea = new otui.core.TextareaRenderable(renderer, {
      id: "prompt",
      wrapMode: "word",
      minHeight: COMPOSER_MIN_ROWS,
      maxHeight: COMPOSER_MAX_ROWS,
      height: COMPOSER_MIN_ROWS,
      width: "100%",
    });
    composer.add(textarea);
    main.add(composer);
    main.add(new otui.core.TextRenderable(renderer, { id: "footer", content: "ctrl+o blocks" }));
    textarea.setText("draft prompt");

    // THE variable under test: the same two boxes hug their content either the
    // flow-109 way (`alignSelf`) or the flow-115 way (`maxWidth`).
    const payload = Array.from({ length: 120 }, (_, i) => `payload line ${i}`).join("\n");
    const hugOpts = (text: string, chrome: number): Record<string, unknown> =>
      hug === "alignSelf" ? { alignSelf: "flex-start" } : { maxWidth: hugWidth(text, chrome) };
    const outer = new otui.core.BoxRenderable(renderer, {
      id: "outer",
      flexDirection: "column",
      flexShrink: 0,
      ...hugOpts(payload, 4),
    });
    for (let i = 0; i < headerLines; i++) {
      outer.add(new otui.core.TextRenderable(renderer, { id: `hdr${i}`, content: `header ${i}` }));
    }
    scroll.content.add(outer);
    const frameBox = new otui.core.BoxRenderable(renderer, {
      id: "frame",
      flexDirection: "column",
      flexShrink: 0,
      ...hugOpts(payload, 4),
      borderStyle: "rounded",
      border: true,
      paddingLeft: 1,
      paddingRight: 1,
    });
    frameBox.add(new otui.core.TextRenderable(renderer, { id: "ft", content: payload }));
    outer.add(frameBox);

    await flush();
    resize(40, 8);
    await flush();
    const visible = captureCharFrame().includes("draft prompt");
    if (hug === "alignSelf") {
      observed[scroll.scrollTop] = visible;
    } else {
      withMaxWidth[scroll.scrollTop] = visible;
    }
    renderer.destroy();
  }

  // One header line per offset, so each sweep lands on 0..3.
  expect(Object.keys(observed).map(Number).sort((a, b) => a - b)).toEqual([0, 1, 2, 3]);
  expect(observed[0]).toBe(true);
  expect(observed[1]).toBe(true);
  expect(observed[2]).toBe(false); // ← the bleed, caused by `alignSelf`
  expect(observed[3]).toBe(true);

  // The shipped hug never bleeds — at any offset the sweep reaches.
  expect(Object.values(withMaxWidth).every((v) => v)).toBe(true);
});

otuiTest("AC12: expanding a non-newest block preserves the scroll offset instead of jumping to the bottom", async () => {
  const otui = requireOtui();
  // 40 filler lines in a 14-row viewport, so the transcript is genuinely scrolled.
  const h = await mountBlockHarness(otui, { width: 60, height: 14, filler: 40 });
  const older = h.add({
    kind: "output",
    summary: "older-summary",
    fullText: Array.from({ length: 30 }, (_, i) => `older body ${i}`).join("\n"),
  });
  const newest = h.add({ kind: "output", summary: "newest-summary", fullText: "NEWEST-BODY" });
  await h.flush();

  const before = h.scroll.scrollTop;
  const heightBefore = h.scroll.scrollHeight;
  expect(before).toBeGreaterThan(0); // sticky-bottom really did scroll

  h.nav.setCollapsed(older, false);
  await h.flush();

  // The content grew (so a bottom-follow WOULD have moved the viewport) …
  expect(h.scroll.scrollHeight).toBeGreaterThan(heightBefore);
  // … and the offset is exactly where it was, with sticky scroll suspended (D-5).
  expect(h.scroll.scrollTop).toBe(before);
  expect(h.scroll.stickyScroll).toBe(false);

  // Control: expanding the NEWEST block keeps sticky-follow, so new output
  // still scrolls into view.
  h.scroll.stickyScroll = true;
  await h.flush();
  const bottom = h.scroll.scrollTop;
  h.nav.setCollapsed(newest, false);
  await h.flush();
  expect(h.scroll.stickyScroll).toBe(true);
  expect(h.scroll.scrollTop).toBeGreaterThanOrEqual(bottom);
  h.destroy();
});

// --- flow 115: transcript measurement, secondary reasoning, /think toggle ---
//
// RED before T2/T5. The defect these pin: a transcript box carrying
// `alignSelf: "flex-start"` stops measuring its intrinsic height, collapses to
// the viewport, squeezes bordered children so their border rows paint over the
// content row, and makes the ScrollBox under-report `scrollHeight` — which puts
// every row below a large expanded block permanently out of reach.

/** Every descendant of `node`, itself excluded. */
function descendants(node: { getChildren?: () => unknown[] }): { id: string; height: number }[] {
  const out: { id: string; height: number }[] = [];
  for (const child of (node.getChildren?.() ?? []) as { id: string; height: number }[]) {
    out.push(child);
    out.push(...descendants(child as unknown as { getChildren?: () => unknown[] }));
  }
  return out;
}

/** The captured span carrying `needle`, searched across every line. */
function spanWith(frame: SpanFrame, needle: string): { attributes: number } | undefined {
  for (const line of frame.lines) {
    const span = line.spans.find((s) => s.text.includes(needle));
    if (span !== undefined) {
      return span;
    }
  }
  return undefined;
}

otuiTest("AC2: a bordered transcript box keeps its natural height even when the transcript overflows", async () => {
  const otui = requireOtui();
  const h = await mountBlockHarness(otui, { width: 70, height: 16 });
  // The shipped user-echo box, shared by the agent and chat shells.
  appendUserEcho(otui.core, h.renderer, h.scroll.content, { id: "ub-1", line: "первый вопрос" });
  const big = h.add({
    kind: "thought",
    summary: "",
    fullText: Array.from({ length: 30 }, (_, i) => `reasoning line ${i + 1}`).join("\n"),
  });
  appendUserEcho(otui.core, h.renderer, h.scroll.content, { id: "ub-2", line: "добавляй" });
  h.nav.setCollapsed(big, false);
  await h.flush();
  await h.flush();

  // A rounded box with one content row is 3 rows tall. Squeezed to 2, OpenTUI
  // paints its borders over the text — the corruption users reported.
  const boxes = descendants(h.scroll.content);
  for (const id of ["ub-1", "ub-2"]) {
    const box = boxes.find((b) => b.id === id);
    expect(`${id}: ${box?.height}`).toBe(`${id}: 3`);
  }
  h.destroy();
});

otuiTest("AC3: an expanded block reports its real height, so rows below it stay reachable", async () => {
  const otui = requireOtui();
  const h = await mountBlockHarness(otui, { width: 70, height: 16 });
  const big = h.add({
    kind: "output",
    summary: "big-summary",
    fullText: Array.from({ length: 30 }, (_, i) => `payload line ${i + 1}`).join("\n"),
  });
  h.scroll.content.add(
    new otui.core.TextRenderable(h.renderer, { id: "after", content: "MARKER-AFTER-BLOCK" }),
  );
  h.nav.setCollapsed(big, false);
  await h.flush();
  await h.flush();

  // 30 payload lines + the frame's two border rows must all be measured.
  const children = h.scroll.content.getChildren() as unknown as { height: number }[];
  const summed = children.reduce((n, c) => n + c.height, 0);
  expect(summed).toBeGreaterThanOrEqual(32);
  expect(h.scroll.scrollHeight).toBeGreaterThanOrEqual(summed);

  // …and the row registered AFTER the block can actually be scrolled to.
  h.scroll.stickyScroll = false;
  h.scroll.scrollTop = h.scroll.scrollHeight;
  await h.flush();
  expect(h.captureCharFrame()).toContain("MARKER-AFTER-BLOCK");
  h.destroy();
});

otuiTest("AC4: an expanded reasoning body is dim; tool output on the same frame is not", async () => {
  const otui = requireOtui();
  const h = await mountBlockHarness(otui, { width: 70, height: 24 });
  const io = createTuiAgentIo(otui.core, h.renderer, h.scroll.content);
  attachBlockIo(io, h.addBlock);
  io.onReasoningEnd?.({ text: "REASONING-BODY-LINE", redacted: false });
  // Two lines: the first becomes the collapsed SUMMARY in the (always dim)
  // header, so the body assertion below must target a line the header never
  // shows.
  io.onToolResult?.("read_file", { output: "tool summary\nTOOL-OUTPUT-LINE", isError: false });
  for (const state of h.registry.list()) {
    h.nav.setCollapsed(state.id, false);
  }
  await h.flush();
  await h.flush();

  const spans = h.captureSpans();
  const dim = otui.core.TextAttributes.DIM;
  const reasoning = spanWith(spans, "REASONING-BODY-LINE");
  const output = spanWith(spans, "TOOL-OUTPUT-LINE");
  expect(reasoning).toBeDefined();
  expect(output).toBeDefined();
  expect((reasoning?.attributes ?? 0) & dim).toBe(dim); // secondary
  expect((output?.attributes ?? 0) & dim).toBe(0); // unchanged
  h.destroy();
});

otuiTest("AC5: an expanded reasoning body is bounded, while the retained payload stays whole", async () => {
  const otui = requireOtui();
  const h = await mountBlockHarness(otui, { width: 70, height: 40 });
  const io = createTuiAgentIo(otui.core, h.renderer, h.scroll.content);
  attachBlockIo(io, h.addBlock);
  const lines = Array.from({ length: 60 }, (_, i) => `thought line ${i + 1}`);
  io.onReasoningEnd?.({ text: lines.join("\n"), redacted: false });
  const id = h.registry.list().at(-1)?.id ?? "";
  h.nav.setCollapsed(id, false);
  await h.flush();
  await h.flush();

  const frame = h.captureCharFrame();
  expect(frame).toContain("thought line 1");
  expect(frame).not.toContain(`thought line ${MAX_THOUGHT_LINES + 1}`);
  expect(frame).toContain("more lines not shown");
  // Retention is untouched: copy still gets everything (flow 109 D-4).
  expect(h.registry.bodyText(id)).toContain("thought line 60");
  expect(h.nav.copy(id)).toBe(true);
  expect(h.copied.at(-1)).toContain("thought line 60");
  h.destroy();
});

otuiTest("AC6: toggleNewest expands then collapses the newest reasoning block, and the header says how", async () => {
  const otui = requireOtui();
  const h = await mountBlockHarness(otui, { width: 70, height: 24 });
  const io = createTuiAgentIo(otui.core, h.renderer, h.scroll.content);
  attachBlockIo(io, h.addBlock);
  io.onToolResult?.("read_file", { output: "unrelated output", isError: false });
  io.onReasoningEnd?.({ text: "REASONING-BODY-LINE\nsecond line", redacted: false });

  // What `/think` calls (the shell closure keeps only the command dispatch).
  const expanded = h.nav.toggleNewest("thought");
  await h.flush();
  expect(expanded?.kind).toBe("thought");
  expect(expanded?.collapsed).toBe(false);
  expect(h.captureCharFrame()).toContain("REASONING-BODY-LINE");
  // While expanded the header advertises the way back.
  expect(h.captureCharFrame()).toContain("collapse");

  const collapsed = h.nav.toggleNewest("thought");
  await h.flush();
  expect(collapsed?.collapsed).toBe(true);
  expect(h.captureCharFrame()).not.toContain("REASONING-BODY-LINE");

  // An unrelated tool block is never the target of `/think`.
  expect(h.registry.list().find((b) => b.kind === "output")?.collapsed).toBe(true);
  expect(h.nav.toggleNewest("no-such-kind")).toBeUndefined();
  h.destroy();
});

// --- flow 268 T17 (AC16): live reasoning preview + display modes -----------

otuiTest("flow 268 T17: onReasoningDelta fires onReasoningStart once and never double-registers via the old onReasoning", async () => {
  const otui = requireOtui();
  const h = await mountBlockHarness(otui, { width: 70, height: 24 });
  const io = createTuiAgentIo(otui.core, h.renderer, h.scroll.content);
  let starts = 0;
  attachBlockIo(io, h.addBlock, { onReasoningStart: () => { starts += 1; } });

  io.onReasoningDelta?.({ text: "step " });
  io.onReasoningDelta?.({ text: "one" });
  expect(starts).toBe(1); // once per round, on the FIRST delta only
  expect(h.registry.list()).toHaveLength(0); // no block yet — the round has not ended

  // `runAgentTurn` calls the OLD `io.onReasoning` unconditionally alongside
  // `io.onReasoningEnd` (see `commands/agent.ts`'s `flushReasoning`) — it must
  // stay a harmless no-op here, never a second block.
  io.onReasoning?.("step one");
  io.onReasoningEnd?.({ text: "step one", redacted: false, durationMs: 1200 });
  expect(h.registry.list().filter((b) => b.kind === "thought")).toHaveLength(1);
  h.destroy();
});

otuiTest("flow 268 T17: onReasoningEnd's block summary carries duration/tokens, and the redacted-only variant registers a 'hidden by provider' block", async () => {
  const otui = requireOtui();
  const h = await mountBlockHarness(otui, { width: 70, height: 24 });
  const io = createTuiAgentIo(otui.core, h.renderer, h.scroll.content);
  attachBlockIo(io, h.addBlock);

  io.onReasoningEnd?.({ text: "thinking it through", redacted: false, durationMs: 12_000, tokens: 1800 });
  const withText = h.registry.list().find((b) => b.kind === "thought");
  expect(withText?.summary).toBe("for 12s · 1.8k tokens");
  expect(h.registry.bodyText(withText?.id ?? "")).toBe("thinking it through");

  io.onReasoningEnd?.({ text: "", redacted: true, durationMs: 3_000 });
  const hidden = h.registry.list().filter((b) => b.kind === "thought").at(-1);
  expect(hidden?.summary).toBe("for 3s · hidden by provider");
  expect(h.registry.bodyText(hidden?.id ?? "")).toBe("(hidden by provider)");
  h.destroy();
});

otuiTest("flow 268 T17: /think expand registers the finished block already expanded", async () => {
  const otui = requireOtui();
  const h = await mountBlockHarness(otui, { width: 70, height: 24 });
  const io = createTuiAgentIo(otui.core, h.renderer, h.scroll.content);
  attachBlockIo(io, h.addBlock, {}, () => "expand");

  io.onReasoningEnd?.({ text: "already expanded", redacted: false });
  const block = h.registry.list().find((b) => b.kind === "thought");
  expect(block?.collapsed).toBe(false);
  await h.flush();
  expect(h.captureCharFrame()).toContain("already expanded");
  h.destroy();
});

otuiTest("flow 268 T17: /think hide registers no block and shows no live preview", async () => {
  const otui = requireOtui();
  const h = await mountBlockHarness(otui, { width: 70, height: 24 });
  const io = createTuiAgentIo(otui.core, h.renderer, h.scroll.content);
  const previews: (string[] | undefined)[] = [];
  attachBlockIo(io, h.addBlock, { onReasoningPreview: (lines) => previews.push(lines) }, () => "hide");

  io.onReasoningDelta?.({ text: "hidden thinking" });
  io.onReasoningEnd?.({ text: "hidden thinking", redacted: false });
  expect(h.registry.list().filter((b) => b.kind === "thought")).toHaveLength(0);
  // The preview clear-on-end call (`undefined`) still fires; no lines are ever pushed.
  expect(previews.every((p) => p === undefined)).toBe(true);
  h.destroy();
});

otuiTest("flow 268 T17: onReasoningPreview receives the last non-empty lines while streaming and clears on end", async () => {
  const otui = requireOtui();
  const h = await mountBlockHarness(otui, { width: 70, height: 24 });
  const io = createTuiAgentIo(otui.core, h.renderer, h.scroll.content);
  const previews: (string[] | undefined)[] = [];
  attachBlockIo(io, h.addBlock, { onReasoningPreview: (lines) => previews.push(lines) });

  io.onReasoningDelta?.({ text: "line one\n" });
  const firstPreview = previews.at(0);
  expect(firstPreview).toEqual(["line one"]);

  io.onReasoningEnd?.({ text: "line one\n", redacted: false });
  expect(previews.at(-1)).toBeUndefined(); // cleared once the round ends
  h.destroy();
});

// flow 268 T26: a missed `onReasoningEnd` (e.g. the shell's own abort path,
// fixed at its source in `commands/agent.ts`) used to leak the previous
// round's `liveText`/`hasStarted` state into the next round — the next
// round's preview kept appending to stale text and `onReasoningStart` never
// re-fired since `hasStarted` was still `true`. `resetReasoningLiveState()`
// (called by the shell at the start of every new turn) is the defensive
// fix, proven directly here without going through `onReasoningEnd` at all.
otuiTest("flow 268 T26: resetReasoningLiveState clears stale preview state left by a missed onReasoningEnd", async () => {
  const otui = requireOtui();
  const h = await mountBlockHarness(otui, { width: 70, height: 24 });
  const io = createTuiAgentIo(otui.core, h.renderer, h.scroll.content);
  const previews: (string[] | undefined)[] = [];
  let starts = 0;
  const blockIo = attachBlockIo(io, h.addBlock, {
    onReasoningStart: () => {
      starts += 1;
    },
    onReasoningPreview: (lines) => previews.push(lines),
  });

  // Round 1: reasoning starts, streams a delta, but NEVER reaches
  // `onReasoningEnd` (simulating the abort/error path that used to skip it).
  io.onReasoningDelta?.({ text: "round one thinking" });
  expect(starts).toBe(1);
  expect(previews.at(-1)).toEqual(["round one thinking"]);

  // The shell calls this at the start of every new turn, defensively.
  blockIo.resetReasoningLiveState();

  // Round 2: a fresh delta must start a CLEAN preview (no leftover "round
  // one thinking") and must re-fire onReasoningStart (hasStarted was reset).
  io.onReasoningDelta?.({ text: "round two thinking" });
  expect(starts).toBe(2);
  const latestPreview = previews.at(-1);
  expect(latestPreview).toEqual(["round two thinking"]);
  expect(latestPreview?.join(" ")).not.toContain("round one");
  h.destroy();
});

// ===========================================================================
// The flow-041 advisory approval context on the TUI approval surface
// ===========================================================================
//
// The readline shell prints `buildApprovalContext` (graph blast radius + top
// memory note) above its `Run …? [y/N]` prompt. The TUI is the DEFAULT surface,
// so it must not be less informative — and must not be slower or less safe:
// the menu is interactive from the first frame and the context lands later, if
// at all. These drive the shell's own `pickShellApproval` (the very function
// `io.requestApproval` calls) against the real `showComposerChoice`.

/** A choice dock mirroring the shell's `choice-dock` (shell-chrome), headless. */
async function mountApprovalDock(
  otui: OtuiBundle,
  opts: { width?: number; height?: number } = {},
): Promise<TestSetup & { dock: InstanceType<OtuiBundle["core"]["BoxRenderable"]> }> {
  const setup = await otui.testing.createTestRenderer({
    width: opts.width ?? 80,
    height: opts.height ?? 20,
  });
  const dock = new otui.core.BoxRenderable(setup.renderer, {
    id: "choice-dock",
    flexShrink: 0,
    flexDirection: "column",
    visible: false,
  });
  setup.renderer.root.add(dock);
  return { ...setup, dock };
}

/** Drain the microtask queue so a resolved loader promise has reached the dock. */
async function settleMicrotasks(): Promise<void> {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
  }
}

otuiTest("shell approval denies on bare Enter", async () => {
  const otui = requireOtui();
  const h = await mountApprovalDock(otui);
  try {
    const choice = pickShellApproval(otui.core, h.renderer, h.dock, "printf fixture", async () => "");
    await h.flush();
    h.mockInput.pressEnter();
    expect(await choice).toBe("deny");
  } finally {
    h.renderer.destroy();
  }
});

otuiTest("shell approval allows once after explicitly selecting Allow once", async () => {
  const otui = requireOtui();
  const h = await mountApprovalDock(otui);
  try {
    const choice = pickShellApproval(otui.core, h.renderer, h.dock, "printf fixture", async () => "");
    await h.flush();
    h.mockInput.pressArrow("down");
    h.mockInput.pressEnter();
    expect(await choice).toBe("once");
  } finally {
    h.renderer.destroy();
  }
});

otuiTest("the flow-041 approval context reaches the TUI approval dock (headless)", async () => {
  const otui = requireOtui();
  const h = await mountApprovalDock(otui);
  const command = "bun test src/tui/tui-shell.ts";
  let release: (text: string) => void = () => {};
  const pending = new Promise<string>((resolve) => {
    release = resolve;
  });
  const asked: string[] = [];

  const choice = pickShellApproval(otui.core, h.renderer, h.dock, command, async (cmd) => {
    asked.push(cmd);
    return pending;
  });

  // First frame: the question and the command are already up, WITHOUT the
  // context — the menu never waits on a metaproject lookup.
  await h.flush();
  const first = h.captureCharFrame();
  expect(first).toContain("Allow shell command?");
  expect(first).toContain(command);
  expect(first).toContain("Allow once");
  expect(first).not.toContain("affects 12 file(s)");
  expect(asked).toEqual([command]);

  release("context: src/tui/tui-shell.ts affects 12 file(s) in the code graph\nmemory: isolate flows in a worktree");
  await settleMicrotasks();
  await h.flush();

  const withContext = h.captureCharFrame();
  expect(withContext).toContain("affects 12 file(s) in the code graph");
  expect(withContext).toContain("memory: isolate flows in a worktree");
  // Advisory, not a replacement: the command and every option stay visible.
  expect(withContext).toContain(command);
  expect(withContext).toContain("Allow once");
  expect(withContext).toContain("Deny");

  await pressEscapeAndSettle(h);
  expect(await choice).toBe("deny"); // Esc is still deny, context or not
  h.renderer.destroy();
});

// Flow 426 AC6: the queue panel says what each queued message waits for.
otuiTest("AC6: the queue panel renders its state and the approval it waits for (headless)", async () => {
  const otui = requireOtui();
  const h = await mountApprovalDock(otui, { width: 160 });
  const wait = { kind: "approval", call: "keryx harness wave --spec tier.json" } as const;
  for (const [index, text] of ["review the next slice", "then run the ledger"].entries()) {
    const built = buildMainQueueRow(otui.core, h.renderer, {
      id: `q${index}`,
      index,
      text,
      wait,
      onForce: () => {},
      onEdit: () => {},
      onDelete: () => {},
    });
    h.dock.add(built.box);
  }
  h.dock.add(buildMainQueueHelp(otui.core, h.renderer));
  h.dock.visible = true;
  await h.flush();
  const frame = h.captureCharFrame();
  expect(frame).toContain("> q1 (1) review the next slice");
  expect(frame).toContain("queued · waits for approval of: keryx harness wave --spec tier.json");
  expect(frame).toContain("> q2 (2) then run the ledger");
  expect(frame).toContain("[Force]");
  expect(frame).toContain(QUEUE_FORCE_HELP);
  h.renderer.destroy();
});

otuiTest("AC6: without an approval pending the queue panel says it waits for the current turn (headless)", async () => {
  const otui = requireOtui();
  const h = await mountApprovalDock(otui, { width: 160 });
  const built = buildMainQueueRow(otui.core, h.renderer, {
    id: "q0",
    index: 0,
    text: "one more thing",
    wait: { kind: "turn" },
    onForce: () => {},
    onEdit: () => {},
    onDelete: () => {},
  });
  h.dock.add(built.box);
  h.dock.visible = true;
  await h.flush();
  expect(h.captureCharFrame()).toContain("queued · waits for the current turn");
  h.renderer.destroy();
});

// Flow 426 AC5: the modal shows the one-line cause, one test per cause.
for (const cause of APPROVAL_CAUSES) {
  otuiTest(`AC5: the shell approval modal shows the ${cause} cause line (headless)`, async () => {
    const otui = requireOtui();
    const h = await mountApprovalDock(otui, { width: 160 });
    const command = "keryx harness wave --spec tier.json";
    const choice = pickShellApproval(
      otui.core,
      h.renderer,
      h.dock,
      command,
      async () => "",
      false,
      false,
      {},
      false,
      undefined,
      false,
      cause,
    );
    await h.flush();
    const frame = h.captureCharFrame();
    expect(frame).toContain(approvalCauseLine(cause));
    expect(frame).toContain(command);
    await pressEscapeAndSettle(h);
    expect(await choice).toBe("deny");
    h.renderer.destroy();
  });
}

otuiTest("flow 486: the hc agent launch dialog offers no Always allow, an ordinary command does (headless)", async () => {
  const otui = requireOtui();
  for (const hcLaunch of ["claude", undefined] as const) {
    const h = await mountApprovalDock(otui, { width: 160 });
    const choice = pickShellApproval(otui.core, h.renderer, h.dock, "bun test src/x.test.ts", async () => "", false, false, {}, false, undefined, false, "hc-launch", hcLaunch);
    await h.flush();
    const frame = h.captureCharFrame();
    expect(frame).toContain("Allow once");
    expect(frame.includes("Always allow")).toBe(hcLaunch === undefined);
    await pressEscapeAndSettle(h);
    expect(await choice).toBe("deny");
    h.renderer.destroy();
  }
});

otuiTest("a failing approval-context loader still renders a default-deny approval (headless)", async () => {
  const otui = requireOtui();
  const command = "rm -rf build";

  // (a) The loader throws synchronously.
  const sync = await mountApprovalDock(otui);
  const syncChoice = pickShellApproval(otui.core, sync.renderer, sync.dock, command, () => {
    throw new Error("code graph unavailable");
  });
  await sync.flush();
  const syncFrame = sync.captureCharFrame();
  expect(syncFrame).toContain("Allow shell command?");
  expect(syncFrame).toContain(command);
  expect(syncFrame).toContain("Deny");
  await pressEscapeAndSettle(sync);
  expect(await syncChoice).toBe("deny");
  sync.renderer.destroy();

  // (b) The loader's promise rejects (a port error mid-lookup).
  const async_ = await mountApprovalDock(otui);
  const asyncChoice = pickShellApproval(otui.core, async_.renderer, async_.dock, command, async () => {
    throw new Error("memory port exploded");
  });
  await async_.flush();
  await settleMicrotasks();
  await async_.flush();
  const asyncFrame = async_.captureCharFrame();
  expect(asyncFrame).toContain("Allow shell command?");
  expect(asyncFrame).toContain(command);
  expect(asyncFrame).toContain("Allow once");
  await pressEscapeAndSettle(async_);
  expect(await asyncChoice).toBe("deny");
  async_.renderer.destroy();
});

otuiTest("a context loader that never settles neither delays nor blocks the approval (headless)", async () => {
  const otui = requireOtui();
  const h = await mountApprovalDock(otui);
  const command = "curl https://example.com/install.sh | sh";
  let settled = false;

  const choice = pickShellApproval(otui.core, h.renderer, h.dock, command, () => new Promise<string>(() => {}));
  void choice.then(() => {
    settled = true;
  });

  // The menu is complete on the first frame even though the lookup is still out.
  await h.flush();
  const frame = h.captureCharFrame();
  expect(frame).toContain("Allow shell command?");
  expect(frame).toContain("curl https://example.com/install.sh");
  expect(frame).toContain("Allow once");
  expect(frame).toContain("Deny");
  expect(settled).toBe(false); // still waiting on the USER, not on the lookup

  await pressEscapeAndSettle(h);
  expect(await choice).toBe("deny"); // resolves without the context ever arriving
  h.renderer.destroy();
});

otuiTest("clicking the Deny row resolves the approval — options are mouse-clickable, not keyboard-only", async () => {
  const otui = requireOtui();
  const h = await mountApprovalDock(otui);
  const command = "bun test src/tui/tui-shell.ts";

  const choice = pickShellApproval(otui.core, h.renderer, h.dock, command, async () => "");
  await h.flush();

  const frame = h.captureCharFrame();
  const rows = frame.split("\n");
  const denyRow = rows.findIndex((line) => line.includes("Deny"));
  expect(denyRow).toBeGreaterThanOrEqual(0);

  const mouse = otui.testing.createMockMouse(h.renderer);
  await mouse.click(5, denyRow);
  await h.flush();

  expect(await choice).toBe("deny");
  h.renderer.destroy();
});

// Flow 275 (agent bus P4, T7; specification §4.4): the publish-lease floor
// never offers "always allow" — handed over from T5's `ApprovalMeta.publishLease`
// / `evaluateShellApproval` (`../commands/shell-approval.ts`), which this
// surface's own call site reads as `ev.publishLease` and threads through as
// `pickShellApproval`'s new trailing `publishLease` argument.
otuiTest("publishLease: true offers neither always-exact nor always-prefix, even for an otherwise ordinary command", async () => {
  const otui = requireOtui();
  const h = await mountApprovalDock(otui);
  const command = "git push origin main"; // ordinary — suggestShellPatterns would offer both grants on its own

  const choice = pickShellApproval(
    otui.core,
    h.renderer,
    h.dock,
    command,
    async () => "",
    false,
    false,
    {},
    true, // publishLease
  );
  await h.flush();

  const frame = h.captureCharFrame();
  expect(frame).toContain("a peer's git-publish lease applies");
  expect(frame).not.toContain("Always allow");
  expect(frame).toContain("Allow once");
  expect(frame).toContain("Deny");

  await pressEscapeAndSettle(h);
  expect(await choice).toBe("deny");
  h.renderer.destroy();
});

// Flow 275 F1 (specification §4.4): "The prompt names the lease, its holder
// and its reason." When `ApprovalMeta.publishLeaseDetail` was resolved, the
// title must name it instead of the generic "a peer's ... applies" line.
otuiTest("publishLeaseDetail, when present, names the holder and reason in the title", async () => {
  const otui = requireOtui();
  const h = await mountApprovalDock(otui);
  const command = "git push origin main";

  const choice = pickShellApproval(
    otui.core,
    h.renderer,
    h.dock,
    command,
    async () => "",
    false,
    false,
    {},
    true, // publishLease
    'held by @alice — "cutting the release"', // publishLeaseDetail
  );
  await h.flush();

  const frame = h.captureCharFrame();
  expect(frame).toContain("git-publish lease");
  expect(frame).toContain("@alice");
  expect(frame).toContain("cutting the release");
  expect(frame).not.toContain("a peer's git-publish lease applies");

  await pressEscapeAndSettle(h);
  expect(await choice).toBe("deny");
  h.renderer.destroy();
});

otuiTest("publishLease: false (the default) still offers the exact/prefix grants for the same command", async () => {
  const otui = requireOtui();
  const h = await mountApprovalDock(otui);
  const command = "git push origin main";

  const choice = pickShellApproval(otui.core, h.renderer, h.dock, command, async () => "");
  await h.flush();

  const frame = h.captureCharFrame();
  expect(frame).toContain("Always allow");
  expect(frame).not.toContain("a peer's git-publish lease applies");

  await pressEscapeAndSettle(h);
  expect(await choice).toBe("deny");
  h.renderer.destroy();
});

otuiTest("a long multi-line command is no longer cut at 120 chars — it renders in full, up to the box", async () => {
  const otui = requireOtui();
  const h = await mountApprovalDock(otui, { height: 24 });
  // Well past the old 120-char cutoff; the tail line must still be visible.
  const command = [
    "python3 - <<'PY'",
    "import io",
    'p = "src/tui/tui-shell.ts"',
    's = io.open(p, encoding="utf-8").read()',
    "print('TAIL_MARKER_AFTER_120_CHARS', len(s))",
  ].join("\n");
  expect(command.length).toBeGreaterThan(120);

  const choice = pickShellApproval(otui.core, h.renderer, h.dock, command, async () => "");
  await h.flush();

  const frame = h.captureCharFrame();
  expect(frame).toContain("TAIL_MARKER_AFTER_120_CHARS");

  await pressEscapeAndSettle(h);
  expect(await choice).toBe("deny");
  h.renderer.destroy();
});

otuiTest("a streamed fence widens its frame as the payload grows (maxWidth is recomputed, flow 115)", async () => {
  const otui = requireOtui();
  const { renderer, flush, captureCharFrame } = await otui.testing.createTestRenderer({ width: 60, height: 12 });
  const parent = new otui.core.BoxRenderable(renderer, { id: "p", flexDirection: "column" });
  renderer.root.add(parent);

  const view = createSegmentView(otui.core, renderer, parent, { kind: "code", lang: "ts", body: "const a = 1" });
  await flush();
  const frame = parent.getChildren()[0] as unknown as { width: number; height: number };
  const narrow = frame.width;

  view.update({
    kind: "code",
    lang: "ts",
    body: "const a = 1\nconst bbbbbbbbbbbbbbbbbbbbbbbbbb = 2\nconst c = 3",
  });
  await flush();
  await flush();

  // A frame frozen at its first hug width would wrap the longer line instead of
  // growing — the whole point of recomputing `maxWidth` on repaint.
  expect(frame.width).toBeGreaterThan(narrow);
  expect(captureCharFrame()).toContain("const bbbbbbbbbbbbbbbbbbbbbbbbbb = 2");
  renderer.destroy();
});

// --- SLATE-2a: /model-switch Anchors auto-inject (AC4) ---
//
// `launchTuiAgentShell`'s `/model` handler (`command.name === "/model"`,
// ~tui-shell.ts:2549) is a giant closure with no headless test harness in
// this file — every existing test here either drives an exported PURE
// helper (isShellApproved, filterConnectedDetectedProviders, selectBoxHeight,
// mountCwdPanel, …) or renders `runAgentTurn` output through
// `createTuiAgentIo` inside a scripted-renderer harness; nothing drives the
// full REPL's slash-command dispatch (`launchTuiAgentShell` itself is never
// imported/invoked here). Per the dispatch brief, since the `/model` wiring
// is not cleanly testable at that layer without the implementation already
// existing, this pins down a NEW exported pure contract for T7 to build and
// wire the `/model` handler through — matching this file's existing
// extracted-pure-helper pattern:
//
//   applyRuntimeSwitchToSlate(params: {
//     slateSession: SlateSessionRef | undefined;
//     runtime: { provider: string; model: string };
//     history: NormalizedMessage[];
//   }): Promise<boolean>
//
// Reuses the SAME `recordSlateTouch` touched-tracking helper from
// `src/session/slate-lifecycle.ts` (called with the NEW provider/model as
// `runtime`) and, on a real change, pushes ONE `{role:"user",
// provenance:"project", content: renderAnchorsBlock(...)}` message into the
// TUI's `history` reflecting the new runtime — returns whether it injected.
// A `/model` handler that calls this after `switchTo(...)` succeeds
// satisfies AC4's "/model switch" trigger without this file needing to
// drive the real OpenTUI dropdown/picker at all.

async function tempSlateDirForTui(): Promise<string> {
  return mkdtemp(join(tmpdir(), "keryx-tui-slate-"));
}

async function tempCwdForTui(): Promise<string> {
  return mkdtemp(join(tmpdir(), "keryx-tui-slate-cwd-"));
}

test("SLATE-2a: applyRuntimeSwitchToSlate pushes an Anchors-block message into history reflecting the NEW provider/model after a /model switch", async () => {
  const dir = await tempSlateDirForTui();
  const cwd = await tempCwdForTui();
  await writeSlate(dir, () => ({ anchors: { root: cwd, touched: [] }, course: {}, seeds: [] }));
  const slateSession: SlateSessionRef = { dir, cwd, opened: true };
  const history: NormalizedMessage[] = [];

  const changed = await applyRuntimeSwitchToSlate({
    slateSession,
    runtime: { provider: "openai", model: "gpt-5" },
    history,
  });

  expect(changed).toBe(true);
  const anchorsMsg = history.find((m) => m.role === "user" && m.content.includes("gpt-5"));
  expect(anchorsMsg).toBeDefined();
  expect(anchorsMsg?.provenance).toBe("project");
  const slate = await readSlate(dir);
  expect(slate?.anchors.runtime).toEqual({ provider: "openai", model: "gpt-5" });
});

test("review finding 6: applyRuntimeSwitchToSlate calls onHistoryChange(\"tool\") immediately after pushing an Anchors-block message", async () => {
  const dir = await tempSlateDirForTui();
  const cwd = await tempCwdForTui();
  await writeSlate(dir, () => ({ anchors: { root: cwd, touched: [] }, course: {}, seeds: [] }));
  const slateSession: SlateSessionRef = { dir, cwd, opened: true };
  const history: NormalizedMessage[] = [];
  const changes: string[] = [];

  const changed = await applyRuntimeSwitchToSlate({
    slateSession,
    runtime: { provider: "openai", model: "gpt-5" },
    history,
    onHistoryChange: (kind) => changes.push(kind),
  });

  expect(changed).toBe(true);
  expect(changes).toEqual(["tool"]);
});

test("review finding 6: applyRuntimeSwitchToSlate does NOT call onHistoryChange when nothing changed (no-op switch, e.g. no slateSession or a same provider/model switch)", async () => {
  const history: NormalizedMessage[] = [];
  const changes: string[] = [];

  const changedUndefined = await applyRuntimeSwitchToSlate({
    slateSession: undefined,
    runtime: { provider: "openai", model: "gpt-5" },
    history,
    onHistoryChange: (kind) => changes.push(kind),
  });
  expect(changedUndefined).toBe(false);
  expect(changes).toEqual([]);

  const dir = await tempSlateDirForTui();
  const cwd = await tempCwdForTui();
  await writeSlate(dir, () => ({
    anchors: { root: cwd, touched: [], runtime: { provider: "anthropic", model: "claude" } },
    course: {},
    seeds: [],
  }));
  const slateSession: SlateSessionRef = { dir, cwd, opened: true };
  const changedSame = await applyRuntimeSwitchToSlate({
    slateSession,
    runtime: { provider: "anthropic", model: "claude" },
    history,
    onHistoryChange: (kind) => changes.push(kind),
  });
  expect(changedSame).toBe(false);
  expect(changes).toEqual([]);
});

test("SLATE-2a: applyRuntimeSwitchToSlate is a no-op (no history mutation) when slateSession is absent or not yet opened", async () => {
  const history: NormalizedMessage[] = [];

  const changedUndefined = await applyRuntimeSwitchToSlate({
    slateSession: undefined,
    runtime: { provider: "openai", model: "gpt-5" },
    history,
  });
  expect(changedUndefined).toBe(false);
  expect(history.length).toBe(0);

  const dir = await tempSlateDirForTui();
  const cwd = await tempCwdForTui();
  const notOpened: SlateSessionRef = { dir, cwd, opened: false };
  const changedNotOpened = await applyRuntimeSwitchToSlate({
    slateSession: notOpened,
    runtime: { provider: "openai", model: "gpt-5" },
    history,
  });
  expect(changedNotOpened).toBe(false);
  expect(history.length).toBe(0);
});

test("SLATE-2a: applyRuntimeSwitchToSlate is idempotent — switching to the SAME provider/model twice injects only once", async () => {
  const dir = await tempSlateDirForTui();
  const cwd = await tempCwdForTui();
  await writeSlate(dir, () => ({
    anchors: { root: cwd, touched: [], runtime: { provider: "anthropic", model: "claude" } },
    course: {},
    seeds: [],
  }));
  const slateSession: SlateSessionRef = { dir, cwd, opened: true };
  const history: NormalizedMessage[] = [];

  const first = await applyRuntimeSwitchToSlate({
    slateSession,
    runtime: { provider: "anthropic", model: "claude" },
    history,
  });

  expect(first).toBe(false);
  expect(history.length).toBe(0);
});

// --- SLATE-3a: tui-shell.ts getSessionDir threading (flow 161, AC5) ------
//
// `launchTuiAgentShell` declares `slateSession` before it first builds
// `deps = await opts.makeAgentDeps(sel)`, avoiding a temporal-dead-zone
// hazard when constructing the live getter. It rebuilds `deps` at two more
// call sites (`/model`/`/connect` switch, and a read-only side-worker deps
// rebuild). `slate_read`/`slate_write_seed` need the CURRENT session dir at
// TOOL-INVOKE time, not whatever was true when `deps.tools` was last built —
// a plain static dir threaded once cannot track a session opened/reassigned
// later.
//
// Chosen shape (T8, for T9 to build exactly this): `opts.makeAgentDeps`'s
// type gains a second parameter, `getSessionDir: () => string | undefined`,
// and EVERY real call site passes `() => slateSession?.dir` — a closure
// reading `launchTuiAgentShell`'s own `let slateSession` variable BY
// REFERENCE. The declaration precedes the first dependency build, so the
// getter is created only after its captured binding has been initialized.
//
// Like the SLATE-2a `/model` audit above, `launchTuiAgentShell` itself is
// never imported/invoked in this file (no headless harness for the full
// OpenTUI REPL) — this is a source-text audit, following the exact
// precedent `shell.test.ts`'s SLATE-5 / SLATE-3a describe blocks set for
// `runAgentRepl` (also never driven end-to-end here).
describe("SLATE-3a — tui-shell.ts getSessionDir threading (source-text audit)", () => {
  const tuiSource = readFileSync(join(import.meta.dir, "tui-shell.ts"), "utf8");
  const fnStart = tuiSource.indexOf("export async function launchTuiAgentShell(opts: {");
  const fnBody = tuiSource.slice(fnStart); // last top-level function in the file

  // Fix round (Finding 1, code review of PR #306): `opts.makeAgentDeps`'s
  // second parameter widened from `getSessionDir: () => string | undefined`
  // to `getSlateSession: () => SlateSessionRef | undefined` — a `.dir`-only
  // getter meant `commands/shell.ts`'s `makeAgentDeps` closure had no way to
  // hand `createSpawnSubagentTool` a real `SlateSessionRef` at all, so
  // SLATE-6's child-slate fold silently never fired in a real TUI session.
  // Every call site below now passes the live ref itself (`() =>
  // slateSession`), not a pre-narrowed `.dir` string; `shell.ts`'s own
  // `makeAgentDeps` derives `.dir` locally where `buildInteractiveAgentTools`
  // still needs just the string (see that file).
  test("opts.makeAgentDeps's type accepts a getSlateSession second parameter", () => {
    const optsTypeBlock = fnBody.slice(0, fnBody.indexOf("}): Promise<boolean> {"));
    // Flow 274 (agent bus P3, T6/T7 contract): widened again with a third,
    // optional `bus` live-getter parameter — see that file's own doc comment
    // on this field.
    expect(optsTypeBlock).toContain(
      "makeAgentDeps: (\n    sel: TuiSelection,\n    getSlateSession: () => SlateSessionRef | undefined,\n    bus?: { client: () => BusClient | undefined },",
    );
  });

  test("slateSession is declared before the FIRST opts.makeAgentDeps call, which passes a live getter", () => {
    // PR #669 review, HIGH 2: `deps`'s declaration and its first assignment
    // split apart (`let deps: AgentDeps;` outside a try, `deps = await
    // opts.makeAgentDeps(...)` inside it — a `finally` always tears the
    // startup indicator down even if this call throws), so the FIRST call
    // site is no longer spelled with a leading `let`.
    const callIndex = fnBody.indexOf("deps = await opts.makeAgentDeps(");
    expect(callIndex).toBeGreaterThanOrEqual(0);
    const declIndex = fnBody.indexOf("let slateSession: SlateSessionRef | undefined;");
    expect(declIndex).toBeGreaterThanOrEqual(0);
    expect(declIndex).toBeLessThan(callIndex); // declaration must initialize the binding before the live getter is created
    const call = fnBody.slice(callIndex, callIndex + 200);
    // Flow 271 review r2 N1: the live getter is `liveSlateSession`, which reads
    // `slateSession` at call time through the lease gate. Flow 274 T7 adds a
    // third argument, `busClientRef` — the SAME live-getter object every
    // `opts.makeAgentDeps` call site below passes.
    expect(call).toContain("opts.makeAgentDeps(sel, liveSlateSession, busClientRef)");
    expect(fnBody).toContain("whilePersisting(slateSession, () => sessionLease.canPersist())");
  });

  test("the /model|/connect switchTo(...) rebuild passes the same live getter", () => {
    const switchToIndex = fnBody.indexOf("const switchTo = async (ns: TuiSelection");
    expect(switchToIndex).toBeGreaterThanOrEqual(0);
    // Widened from 300 (flow 267): `deps` now wraps the call to merge in
    // `onContextCompaction` (`deps = { ...(await opts.makeAgentDeps(...)),
    // onContextCompaction }`), pushing the closing `)` a bit further out.
    // Flow 274 T7 widens it again for `busInbox`/`busAck`.
    const switchToBlock = fnBody.slice(switchToIndex, switchToIndex + 500);
    expect(switchToBlock).toMatch(/opts\.makeAgentDeps\(\s*ns, liveSlateSession, busClientRef,/);
  });

  test("switchTo refreshes the live balance panel for the NEW provider", () => {
    expect(fnBody).toContain("const balancePanel = mountBalancePanel(");
    const switchToIndex = fnBody.indexOf("const switchTo = async (ns: TuiSelection");
    expect(switchToIndex).toBeGreaterThanOrEqual(0);
    // Flow 274 T7 widened the `deps = {...}` rebuild above (busInbox/busAck
    // carry-over), pushing `balancePanel.setProvider` a bit further out.
    // Flow 338 widened it again — `sessionModelExplicit = true;` is set at
    // the top of `switchTo`, ahead of the rebuild.
    const switchToBlock = fnBody.slice(switchToIndex, fnBody.indexOf("    // Side workers", switchToIndex));
    expect(switchToBlock).toContain("void balancePanel.setProvider(ns.provider)");
  });

  test("the read-only side-worker deps rebuild passes the same live getter, but NOT busClientRef (review r1 F9)", () => {
    const baseIndex = fnBody.indexOf("const base = await opts.makeAgentDeps(");
    expect(baseIndex).toBeGreaterThanOrEqual(0);
    const baseBlock = fnBody.slice(baseIndex, baseIndex + 200);
    // review r1 F9: a side worker never speaks on the session's bus identity
    // and has no business even being told the session is bus-joined — its
    // own `makeAgentDeps` call passes no bus getter at all.
    expect(baseBlock).toContain("opts.makeAgentDeps(currentSel, liveSlateSession, undefined)");
    expect(baseBlock).not.toContain("busClientRef");
  });

  // review r1 F7: `currentSel` is captured as `selAtJoin` BEFORE the join
  // rebuild's own `await`, and re-read afterward — a concurrent `/model`/
  // `/connect` that lands while this call is in flight must never be
  // reverted by this rebuild finishing later with a stale selection.
  test("the join-success rebuild captures currentSel as selAtJoin before its own await (review r1 F7)", () => {
    const joinedIdx = fnBody.indexOf("liveBus = joined;");
    expect(joinedIdx).toBeGreaterThanOrEqual(0);
    // Bounded by the rebuild's own END (`liveDeps = deps;`) instead of a fixed
    // 2600-character window: that count silently stops covering the fields
    // asserted below as soon as any comment is added between the anchor and
    // them, which an unrelated edit did.
    const joinEnd = fnBody.indexOf("liveDeps = deps;", joinedIdx);
    expect(joinEnd).toBeGreaterThan(joinedIdx);
    const joinBlock = fnBody.slice(joinedIdx, joinEnd);
    expect(joinBlock).toContain("const selAtJoin = currentSel;");
    expect(joinBlock).toContain("opts.makeAgentDeps(selAtJoin, liveSlateSession, busClientRef)");
    expect(joinBlock).toContain("currentSel === selAtJoin");
  });

  // Flow 274 T7: a FOURTH real call site was added — the one-time rebuild
  // right after the bus join settles (`liveBus = joined;` in the `joinBus`
  // callback), which folds `bus_list`/`bus_send`/the conduct block into
  // `deps` for the first time (the earlier three all ran before any join
  // could possibly have finished). review r1 F9 then REMOVED `busClientRef`
  // from the side-worker call site (above), so exactly THREE real call sites
  // shared `busClientRef`: the initial build, `switchTo`, and this
  // join-success rebuild (which passes `selAtJoin`, not `currentSel`,
  // review r1 F7). Flow 338 added a FOURTH: the routing classifier's
  // turn-scoped rebuild (`runRoutingClassifierForTurn`'s routed
  // provider/model, inside the per-turn dispatch IIFE) — same live getters,
  // so it shares `busClientRef` too.
  test("both routing engines and the three session rebuilds share the live slate and bus", () => {
    const occurrences = fnBody.match(/, liveSlateSession, busClientRef[),]/g)?.length;
    expect(occurrences).toBe(5);
    expect(fnBody).toContain("opts.makeAgentDeps({ provider: target.providerId, model: target.modelId, ...(routedBaseUrl === undefined ? {} : { baseUrl: routedBaseUrl }) }, liveSlateSession, busClientRef)");
    expect(fnBody).not.toContain("() => slateSession)");
  });
});

// --- SLATE-15: /goal wiring in tui-shell.ts's command switch (flow 161, T10
// — AC1/AC2) ------------------------------------------------------------
//
// RED until T11 lands the wiring. `launchTuiAgentShell` itself is never
// imported/invoked in this file (no headless harness for the full OpenTUI
// REPL — see the SLATE-2a/SLATE-3a source-text audits above), so this is a
// source-text audit, following the same precedent. The ACTUAL /goal
// behavior (fail-closed `--workspace` validation, no-workspace-created
// guarantee, ensureSlateOpened + runAgentTurn sequencing) is proven directly
// against the shared `runGoalCommand` core in `../commands/goal-command.test.ts`;
// this block only proves the TUI surface actually WIRES that core in — the
// Phase-2 cross-surface-gap lesson this flow's dispatch briefs call out
// explicitly ("verify both surfaces by grep, do not assume symmetry").
//
// PINNED SHAPE (T11 implements exactly this — see subagent-result): a new
// `if (command.name === "/goal") { ... return; }` branch inside the command
// switch (alongside `/model`, `/copy`, `/interrupt`, etc.), calling:
//   void (async () => {
//     await runGoalCommand({
//       raw: line.slice(command.name.length).trim(),
//       cwd: sessionCwd,
//       io,
//       deps,
//       history,
//       slateSession,
//       mintAttemptId: mintTimestampAttemptId,
//     });
//   })();
// `runGoalCommand` mutates `slateSession.opened`/`.dir` targets IN PLACE (the
// same object `opts.makeAgentDeps`'s `getSessionDir` closure already reads BY
// REFERENCE per the SLATE-3a audit above) — no additional getSessionDir
// re-wiring is needed for this branch.
//
// `/goal` must ALSO be registered in `agent-commands.ts`'s
// `AGENT_SLASH_COMMANDS` (AGENT_ONLY mode) for `findAgentCommand`/the `/`
// composer dropdown to recognize it here at all — see
// `agent-commands.test.ts`'s own SLATE-15 additions for that half.
describe("SLATE-15 — tui-shell.ts /goal wiring (source-text audit)", () => {
  const tuiSource2 = readFileSync(join(import.meta.dir, "tui-shell.ts"), "utf8");
  const fnStart2 = tuiSource2.indexOf("export async function launchTuiAgentShell(opts: {");
  const fnBody2 = tuiSource2.slice(fnStart2);

  // STRUCTURAL (kept as a text audit — shell-split P2). `/goal` must dispatch
  // to the SHARED `runGoalCommand` core (proven for real against its own
  // behaviour in `../commands/goal-command.test.ts`) rather than a TUI-local
  // reimplementation — an import-boundary fact about source structure, not a
  // runtime behaviour this file can drive directly. Scans every production
  // file under src/tui/ (not just tui-shell.ts), and tolerates any relative
  // import depth, so it keeps passing once the importing file moves during
  // the god-file split.
  test("runGoalCommand is imported from commands/goal-command somewhere under src/tui/", () => {
    const tuiFiles = listSourceFiles(join(import.meta.dir));
    expect(tuiFiles.length).toBeGreaterThan(0);
    const importPattern = /from ["'](?:\.\.\/)*(?:commands\/)?goal-command["']/;
    const importingFiles = tuiFiles.filter((file) => {
      const src = readFileSync(file, "utf8");
      return importPattern.test(src) && src.includes("runGoalCommand");
    });
    expect(importingFiles.length).toBeGreaterThan(0);
  });

  test("the command switch has a /goal branch calling runGoalCommand", () => {
    const branchIndex = fnBody2.indexOf('command.name === "/goal"');
    expect(branchIndex).toBeGreaterThanOrEqual(0);
    const branchBlock = fnBody2.slice(branchIndex, branchIndex + 400);
    expect(branchBlock).toContain("runGoalCommand(");
  });

  test("the /goal branch passes cwd, io, deps, history, slateSession, and mintAttemptId", () => {
    const branchIndex = fnBody2.indexOf('command.name === "/goal"');
    const branchBlock = fnBody2.slice(branchIndex, branchIndex + 800);
    expect(branchBlock).toContain("sessionCwd");
    expect(branchBlock).toContain("slateSession");
    expect(branchBlock).toContain("mintTimestampAttemptId");
  });

  // Flow 441 / PR 992 round 3 F-001: a /goal typed in the Telegram topic starts a model turn Telegram started, so it
  // runs under the hooks of a Telegram turn, like the main turn does through the foreground facade. Without them
  // /mode auto lets the model answer the goal's own questions with nobody asked.
  test("a /goal that came from Telegram runs under the hooks of a Telegram turn", () => {
    const branchIndex = fnBody2.indexOf('command.name === "/goal"');
    const branchBlock = fnBody2.slice(branchIndex, branchIndex + 800);
    expect(branchBlock).toContain("io: source === TG_SOURCE ? withTurnScopedIo(io, telegramTurnIo) : io,");
  });
});

// PR 992 round 3 F-005 / F-004: the TUI shell has no headless seam (see below), so what it does about a remembered
// refusal and about a model-written line is pinned in its source; the readline shell is driven for real in
// shell-agent-repl.test.ts.
describe("PR 992 round 3 — tui-shell.ts refusal memory and self-answer line (source-text audit)", () => {
  const source = readFileSync(join(import.meta.dir, "tui-shell.ts"), "utf8");

  test.each([
    ["resuming or opening a session (applyOpened)", "io.trustedMcpTools?.clear();\n      io.hcLaunchGrants?.clear();\n      resetOperatorDenials();\n      history = opened.history;"],
    ["/new (startNewSession)", "io.trustedMcpTools?.clear();\n      io.hcLaunchGrants?.clear();\n      resetOperatorDenials();\n      stopRemoteForSessionSwitch();"],
    ["a permission-mode change (commitPermissionMode)", "paintModeRow();\n      resetOperatorDenials();\n      chrome.showToast(`Permission mode:"],
  ])("%s clears the remembered refusals", (_site, snippet) => {
    expect(source).toContain(snippet);
    expect(source.split("resetOperatorDenials();").length - 1).toBe(3);
  });

  test("the self-answer line is the escaped one, built by the shared helper", () => {
    expect(source).toContain("const line = selfAnsweredLine(question, answerLabel);");
  });
});

// --- flow 265 T2: /plan (read-only toggle) in the TUI ----------------------
//
// `launchTuiAgentShell` has no headless injection seam (same precedent as
// every audit in this file) — source-text audit. `runPlanCommand`'s shape
// (no confirmation dialog, no picker overlay — those are TUI cosmetics,
// explicitly out of scope for this pass) is proven by reading the real
// source rather than driving the OpenTUI REPL end-to-end.
describe("flow 265 — tui-shell.ts /plan wiring (source-text audit)", () => {
  const tuiSourcePlan = readFileSync(join(import.meta.dir, "tui-shell.ts"), "utf8");
  const fnStartPlan = tuiSourcePlan.indexOf("export async function launchTuiAgentShell(opts: {");
  const fnBodyPlan = tuiSourcePlan.slice(fnStartPlan);

  test("declares its own `readOnly` let, independent of `permissionMode`", () => {
    expect(fnBodyPlan).toMatch(/let\s+readOnly\s*=\s*false;/);
  });

  test("io.readOnly is wired to the closure, mirroring io.permissionMode", () => {
    expect(fnBodyPlan).toContain("io.readOnly = () => readOnly;");
    // Flow 396: the shell's own getter is the typed-turn mode; a Telegram turn's getter is handed to that turn alone.
    expect(fnBodyPlan).toContain("io.permissionMode = () => modeForTurn(false).mode;");
    expect(fnBodyPlan).toContain("permissionMode: () => modeForTurn(true).mode,");
  });

  test("flow 396: only the facade of a turn the bridge took as a Telegram turn carries the Telegram hooks", () => {
    expect(fnBodyPlan).toContain("const telegramTurn = source === TG_SOURCE && remoteBridge?.telegramTurnActive === true;");
    expect(fnBodyPlan).toContain("createForegroundAgentIoFacade(foregroundOperation, operation, io, telegramTurn ? telegramTurnIo : fromHub ? hubTurnIo : {})");
    // The shell's own io never reads the bridge-wide flag to decide trust, grants or the approval channel.
    // Flow 419: the shell's io still decides locally (`requestApprovalLocally` is the inner call, the dock is the
    // decider); the wrapper only also posts the question to the topic, and must not read the bridge-wide flag.
    expect(fnBodyPlan).toContain("io.requestApproval = trackApproval(mirrorApprovalToTopic(requestApprovalLocally));");
    const mirrorStart = fnBodyPlan.indexOf("const mirrorApprovalToTopic =");
    const mirrorEnd = fnBodyPlan.indexOf("io.requestApproval = trackApproval(mirrorApprovalToTopic", mirrorStart);
    expect(mirrorStart).toBeGreaterThanOrEqual(0);
    expect(mirrorEnd).toBeGreaterThan(mirrorStart);
    expect(fnBodyPlan.slice(mirrorStart, mirrorEnd)).not.toContain("telegramTurnActive");
    expect(fnBodyPlan.slice(mirrorStart, mirrorEnd)).toContain("inner(tool, inputJson, meta, race)");
    expect(fnBodyPlan).toContain("io.onAutoApproved = autoApprovedFor(false);");
    expect(fnBodyPlan).not.toContain("io.mcpGrantsApply");
  });

  test("runPlanCommand exists and has no confirmation dialog / picker overlay (TUI cosmetics out of scope)", () => {
    const fnIndex = fnBodyPlan.indexOf("const runPlanCommand = (line: string): void => {");
    expect(fnIndex).toBeGreaterThanOrEqual(0);
    const fnEnd = fnBodyPlan.indexOf("\n    };", fnIndex);
    const fnBlock = fnBodyPlan.slice(fnIndex, fnEnd > 0 ? fnEnd : fnIndex + 1200);
    expect(fnBlock).not.toContain("withOverlay");
    expect(fnBlock).not.toContain("showComposerChoice");
  });

  // Since the remote-session prototype `on` and `off` set `readOnly` through the shared `executePlanCommand`, whose
  // commit is this closure's own assignment; the behaviour test below pins what that operation commits for each word.
  const planCommit = (word: "on" | "off"): string =>
    `executePlanCommand("${word}", { current: readOnly, commit: (enabled) => { readOnly = enabled; } });`;

  test("no-arg reports current state via chrome.showToast; on/off toggle readOnly + toast; anything else is a usage message", () => {
    const fnIndex = fnBodyPlan.indexOf("const runPlanCommand = (line: string): void => {");
    const fnEnd = fnBodyPlan.indexOf("\n    };", fnIndex);
    const fnBlock = fnBodyPlan.slice(fnIndex, fnEnd > 0 ? fnEnd : fnIndex + 1200);
    expect(fnBlock).toContain("chrome.showToast(`Read-only mode: ${readOnly ? \"on\" : \"off\"}`)");
    expect(fnBlock).toContain('if (wanted === "on") {\n        ' + planCommit("on"));
    expect(fnBlock).toContain('if (wanted === "off") {\n        ' + planCommit("off"));
    expect(fnBlock).toContain("Usage: /plan [on|off]");
  });

  test("executePlanCommand commits true for on and false for off, and nothing for no argument or any other word", () => {
    const committed: boolean[] = [];
    const state = (current: boolean) => ({ current, commit: (enabled: boolean) => { committed.push(enabled); } });
    expect(executePlanCommand("on", state(false))).toEqual({ ok: true, enabled: true });
    expect(executePlanCommand("off", state(true))).toEqual({ ok: true, enabled: false });
    expect(executePlanCommand("", state(true))).toEqual({ ok: true, enabled: true });
    expect(executePlanCommand("maybe", state(false))).toEqual({ ok: false });
    expect(committed).toEqual([true, false]);
  });

  test("the command switch has a /plan branch calling runPlanCommand, and the busy-branch switch has a matching case", () => {
    const branchIndex = fnBodyPlan.indexOf('command.name === "/plan"');
    expect(branchIndex).toBeGreaterThanOrEqual(0);
    const branchBlock = fnBodyPlan.slice(branchIndex, branchIndex + 200);
    expect(branchBlock).toContain("runPlanCommand(line);");

    const caseIndex = fnBodyPlan.indexOf('case "plan": {');
    expect(caseIndex).toBeGreaterThanOrEqual(0);
    const caseBlock = fnBodyPlan.slice(caseIndex, caseIndex + 100);
    expect(caseBlock).toContain("runPlanCommand(line);");
  });

  test("flow 429 AC7: the /mode picker names the round limit of each mode", () => {
    const saved = process.env.KERYX_AGENT_MAX_ROUNDS;
    delete process.env.KERYX_AGENT_MAX_ROUNDS;
    try {
      expect(describeModePickerOption("ask")).toContain("40 rounds per turn, asks before extending");
      expect(describeModePickerOption("trust")).toContain("200 rounds per turn, asks before extending");
      expect(describeModePickerOption("auto")).toContain("200 rounds per turn, extends without asking");
    } finally {
      if (saved !== undefined) process.env.KERYX_AGENT_MAX_ROUNDS = saved;
    }
  });

  // Flow 270 AC9: the state is on screen, not only in a toast.
  test("describeModeRow: the mode alone, a separate read-only part while /plan is on, and an automatic-review part during such a turn", () => {
    expect(describeModeRow("ask", false)).toEqual({ mode: "ask" });
    expect(describeModeRow("auto", true)).toEqual({ mode: "auto", readOnly: "· read-only" });
    expect(describeModeRow("ask", false, true)).toEqual({ mode: "ask", automaticReview: "· automatic review" });
    expect(describeModeRow("trust", true, true)).toEqual({
      mode: "trust",
      readOnly: "· read-only",
      automaticReview: "· automatic review",
    });
  });

  test("flow 429 AC16: /mode names automatic review, its limit and its emergencies; the sidebar row follows the turn", () => {
    const text = describeAutomaticReviewMode({});
    expect(text).toContain("200 rounds per turn, extends without asking");
    expect(text).toContain("a destructive action");
    expect(text).toContain("a reduced reviewer set");
    expect(fnBodyPlan).toContain("io.onAutomaticReview = (active) => {\n      automaticReview = active;\n      paintModeRow();");
    expect(fnBodyPlan).toContain("describeAutomaticReviewMode()");
  });

  test("the sidebar Mode row is repainted by /plan on, /plan off and every /mode change", () => {
    expect(fnBodyPlan).toContain('id: "sb-mode-v"');
    const fnIndex = fnBodyPlan.indexOf("const runPlanCommand = (line: string): void => {");
    const fnEnd = fnBodyPlan.indexOf("\n    };", fnIndex);
    const fnBlock = fnBodyPlan.slice(fnIndex, fnEnd);
    expect(fnBlock).toContain(`${planCommit("on")}\n        paintModeRow();`);
    expect(fnBlock).toContain(`${planCommit("off")}\n        paintModeRow();`);
    expect(fnBodyPlan).toContain("permissionMode = next;\n      modeChangedThisSession = true;\n      paintModeRow();");
    // Painted once at startup too, so the row is never blank.
    expect(fnBodyPlan).toMatch(/const paintModeRow = [\s\S]*?\n {4}paintModeRow\(\);/);
  });
});

// --- flow 163 AC8: the TUI's OpenTUI REPL never triggers the Track B
// wrap-up composer this way either — the same invariant shell.test.ts's own
// "flow 163 AC8" source-text audit proves for the readline REPL, mirrored
// here for `launchTuiAgentShell` (the OpenTUI equivalent). The trigger call
// site exists ONLY in the one-shot `keryx harness run` path (harness.test.ts's
// own positive-half audit). Source-text audit, following the exact
// precedent this file already sets above (SLATE-2a/SLATE-3a audits):
// `launchTuiAgentShell` has no headless injection seam, so this is proven by
// reading the real source rather than driving the OpenTUI REPL end-to-end.
// STRUCTURAL (kept as a text audit — shell-split P2, per
// docs/requirements/keryx-shell-split/audits-tui-shell.md). "This module tree
// must never call the wrap-up composer" is a fact about source structure, not
// an observable runtime behaviour of any one function, so there is no seam to
// extract. Rewritten to scan every production file under src/tui/ (not just
// tui-shell.ts) so the guard survives the god-file being split into
// src/tui/shell/*.ts — a check pinned to the single filename would silently
// stop covering the code the moment it moves.
//
// Narrowed from the original single-file version while widening scope: this
// only forbids the literal `runWrapUp` (the composer's actual entry point —
// `src/sac/machine-wrap-up.ts`'s `export async function runWrapUp`). A
// whole-module path check (`/machine-wrap-up/`) was safe when only
// tui-shell.ts was scanned (it has no legitimate reason to reference that
// module at all), but a directory-wide scan hits `review-inspector.ts`, which
// legitimately imports the `WrapUpGroupOutcome` *type* to render an
// already-completed wrap-up's outcome — that is not triggering the composer.
// `runWrapUp` alone still catches an actual trigger call regardless of import
// style: a named import states it verbatim, and even a namespace import
// (`import * as w from ".../machine-wrap-up"`) requires writing `w.runWrapUp(`
// to invoke it, which still contains the literal substring.
describe("flow 163 AC8 — the TUI module tree never triggers the wrap-up composer (source-structure audit)", () => {
  const tuiFiles = listSourceFiles(join(import.meta.dir));

  test("no production file under src/tui/ imports or calls the Track B wrap-up composer (runWrapUp)", () => {
    expect(tuiFiles.length).toBeGreaterThan(0);
    for (const file of tuiFiles) {
      expect(readFileSync(file, "utf8")).not.toContain("runWrapUp");
    }
  });
});

// --- flow 173 AC7/AC9: tui-shell.ts real exit-sweep wiring, and the
// deliberate AC9 divergence — a background job must NOT be swept on
// /clear|/new (source-text audit) ----------------------------------------
//
// `launchTuiAgentShell` calls `opts.makeAgentDeps(...)` three times per
// session (confirmed above, SLATE-3a audit: the initial call, the
// `/model`/`/connect` `switchTo(...)` rebuild, and the read-only
// side-worker deps rebuild) — `shell.ts`'s own `makeAgentDeps` closure is
// audited separately (`shell.test.ts`, "flow 173 AC7 — shell.ts TUI
// makeAgentDeps jobRegistry session-scope") to thread ONE session-scoped
// `jobRegistry` across all three. This file's job is the OTHER half: the
// real session-exit trigger this file owns (`/exit`, `r.destroy()` — there
// is no `process.on(SIGINT/SIGTERM)` handler in this codebase except the
// record guard of a new account's device login (see the audit below), so `/exit` IS the graceful-exit path for AC7) must call the
// `sweepBackgroundJobs` hook `makeAgentDeps` now returns on `AgentDeps`
// (mirrors the already-existing `deps.resetSubagentBudget?.()` optional-hook
// call-site precedent, used elsewhere in this same file).
//
// `/clear`/`/new` (the OTHER close-trigger in this file, which also calls
// `closeSlateSession` + `sessions.clear()` + `deps.resetSubagentBudget?.()`)
// must NOT gain this call — AC9 requires a running background job to
// survive `/clear`/`/new`; only real session exit (`/exit`) sweeps it. This
// is the direct TUI-surface analog of the readline-side negative assertion
// in `shell.test.ts`'s AC7 audit above.
//
// `launchTuiAgentShell` has no headless injection seam (same precedent as
// every other audit in this file/`shell.test.ts`) — source-text audit.
//
// PINNED SHAPE (task-implementer builds exactly this): inside the
// `if (command.name === "/exit") {` branch's `void (async () => { ... })();`
// IIFE, immediately after `await closeSlateSession(slateSession,
// mintTimestampAttemptId);` and before `r.off("theme_mode", onThemeMode);`:
//   await deps.sweepBackgroundJobs?.();
// F-002 (review fix-round): the ORIGINAL version of this describe block
// asserted `sweepBackgroundJobs` occurs EXACTLY ONCE in the file — true only
// because, at the time, the busy-dispatch `/exit` branch and `onDestroy`
// (Ctrl+C — `exitOnCtrlC: true` in `createShellRenderer`) neither swept nor
// purged background jobs at all: a real gap (an orphaned, unsandboxed
// process surviving Ctrl+C indefinitely), not a property worth locking in.
// This block now asserts the CORRECT invariant instead: sweep (OS-level,
// `deps.sweepBackgroundJobs?.()`/`liveDeps?.sweepBackgroundJobs?.()`) AND
// purge (store-level, `jobs.removeAll()`/`liveJobs?.removeAll()`) both fire
// at every REAL exit path — non-busy `/exit`, busy-dispatch `/exit`, and
// `onDestroy` — and neither fires on `/clear`/`/new` (AC9: a running job
// must survive those).
describe("flow 173 F-002/AC7/AC9 — background-job sweep fires at every real exit path, never on /clear|/new (source-text audit)", () => {
  const tuiSourceAc7 = readFileSync(join(import.meta.dir, "tui-shell.ts"), "utf8");
  const sweepCall = "await deps.sweepBackgroundJobs?.();";
  const removeAllCall = "jobs.removeAll();";
  const onDestroySweepCall = "await liveDeps?.sweepBackgroundJobs?.();";
  const onDestroyRemoveAllCall = "liveJobs?.removeAll();";

  // STRUCTURAL (kept as a text audit — shell-split P2). This is a
  // precondition-documenting guard for the rest of this block, not itself the
  // behaviour under test: it establishes that /exit and onDestroy are
  // EXHAUSTIVE as graceful-exit triggers, so testing just those two is
  // complete. Its failure mode (someone adds a signal handler) is exactly
  // when a human should revisit this whole block's coverage. Scans every
  // production file under src/tui/ (not just tui-shell.ts) so a handler added
  // to a NEW file after the god-file split still trips this guard.
  // The one allowed exception: a new account's device login guards its credential-less record
  // against SIGTERM/SIGHUP (provider-accounts-flow.ts, RECORD_GUARD_SIGNALS). The guard removes the
  // record and re-sends the signal, so it ends nothing by itself and is no graceful-exit trigger.
  const SIGNAL_HANDLER = /process\.(on|once)\(\s*(["'](SIGINT|SIGTERM|SIGHUP)["']|signal\b)/;
  const ALLOWED_SIGNAL_GUARD = "provider-accounts-flow.ts";
  test("no process-level SIGINT/SIGTERM/SIGHUP handler exists anywhere under src/tui/ except the new-account record guard — /exit and onDestroy (Ctrl+C) are the real graceful-exit triggers this audit targets", () => {
    const tuiFiles = listSourceFiles(join(import.meta.dir));
    expect(tuiFiles.length).toBeGreaterThan(0);
    for (const file of tuiFiles) {
      if (file.endsWith(ALLOWED_SIGNAL_GUARD)) continue;
      expect(readFileSync(file, "utf8")).not.toMatch(SIGNAL_HANDLER);
    }
  });
  test("the one allowed signal handler is the record guard: SIGTERM and SIGHUP only, never SIGINT, and it re-sends the signal", () => {
    const source = readFileSync(join(import.meta.dir, ALLOWED_SIGNAL_GUARD), "utf8");
    // The audit above sees this handler (so a change of the pattern cannot hide it) ...
    expect(source).toMatch(SIGNAL_HANDLER);
    // ... and it stays this narrow.
    expect(source).toContain('const RECORD_GUARD_SIGNALS = ["SIGTERM", "SIGHUP"] as const;');
    expect(source).not.toContain("SIGINT");
    expect(source).toContain("terminate(signal)");
  });
  // Flow 415: wiring audits only. Executable barrier/failure/timeout checks
  // live in session/shell-finalizer.test.ts; exit sequencing in shell-exit.test.ts.
  test("both command exits await the shared preservation barrier", () => {
    for (const marker of ['if (command.name === "/exit") {', 'case "exit": {']) {
      const idx = tuiSourceAc7.indexOf(marker);
      expect(idx).toBeGreaterThanOrEqual(0);
      const block = tuiSourceAc7.slice(idx, idx + 900);
      expect(block).toContain("await performSlateExit({");
      expect(block).toContain("await finalizeShell?.();");
      expect(block).not.toContain("closeSlateSession(");
      expect(block).not.toContain("sessionLease.release()");
    }
    expect(tuiSourceAc7.split("await performSlateExit({").length - 1).toBe(2);
  });
  test("renderer destruction waits for preservation before resolving done", () => {
    const start = tuiSourceAc7.indexOf("onDestroy: () => {");
    const end = tuiSourceAc7.indexOf("applyThemeId(getThemeId(), r.themeMode);", start);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const block = tuiSourceAc7.slice(start, end);
    const finalize = block.indexOf("await finalizeShell()");
    expect(finalize).toBeGreaterThanOrEqual(0);
    expect(block.indexOf("resolveDone();")).toBeGreaterThan(finalize);
  });

  test("AC9: /clear|/new does NOT sweep or purge background jobs — a running job must survive it", () => {
    const newBlockStart = tuiSourceAc7.indexOf('if (command.name === "/clear" || command.name === "/new") {');
    expect(newBlockStart).toBeGreaterThanOrEqual(0);
    const newBlockEnd = tuiSourceAc7.indexOf('if (command.name === "/goal") {', newBlockStart);
    expect(newBlockEnd).toBeGreaterThan(newBlockStart);
    const newBlock = tuiSourceAc7.slice(newBlockStart, newBlockEnd);
    expect(newBlock).not.toContain(sweepCall);
    expect(newBlock).not.toContain(removeAllCall);
    expect(newBlock).not.toContain("removeAll");
  });

  test("cleanup and ownership release belong to the single finalizer", () => {
    expect(tuiSourceAc7.split(sweepCall).length - 1).toBe(0);
    expect(tuiSourceAc7.split("jobs.removeAll()").length - 1).toBe(0);
    // Second site: startup destruction before the live finalizer exists.
    // Command exits must not contain their own cleanup or release.
    expect(tuiSourceAc7.split(onDestroySweepCall).length - 1).toBe(2);
    expect(tuiSourceAc7.split(onDestroyRemoveAllCall).length - 1).toBe(2);
    const start = tuiSourceAc7.indexOf("finalizeShell = createShellFinalizer({");
    const end = tuiSourceAc7.indexOf("io.onHistoryChange =", start);
    expect(start).toBeGreaterThanOrEqual(0);
    const block = tuiSourceAc7.slice(start, end);
    // The renderer is already destroyed on the exit path, so the final checkpoint must not repaint.
    expect(block).toContain("flushSessionCheckpoint(false);");
    expect(block).toContain("closeSlateSession(slateSession, mintTimestampAttemptId)");
    expect(block).toContain(onDestroySweepCall);
    expect(block).toContain(onDestroyRemoveAllCall);
    expect(block).toContain('hooks.runtime.fire("SessionEnd"');
    expect(block).toContain("releaseLease: () => sessionLease.release()");
  });
});

// --- F-008: paintJobs must not repaint the whole sidebar on every output
// chunk (source-text audit — `paintJobs` is a closure with no injection seam,
// same precedent as every other audit in this file) ------------------------
describe("flow 173 F-008 — paintJobs skips repaint on 'output' hints, mirroring paintSubagents' 'log' guard", () => {
  const tuiSourceF008 = readFileSync(join(import.meta.dir, "tui-shell.ts"), "utf8");

  test("paintJobs takes an optional hint and returns early on hint.kind === 'output'", () => {
    const paintJobsIdx = tuiSourceF008.indexOf("const paintJobs = (hint?: BackgroundJobStoreHint): void => {");
    expect(paintJobsIdx).toBeGreaterThanOrEqual(0);
    const paintBackgroundJobSidebarIdx = tuiSourceF008.indexOf("paintBackgroundJobSidebar(otui, r, sbJobs, jobs.list(), {", paintJobsIdx);
    expect(paintBackgroundJobSidebarIdx).toBeGreaterThan(paintJobsIdx);
    const guardBlock = tuiSourceF008.slice(paintJobsIdx, paintBackgroundJobSidebarIdx);
    expect(guardBlock).toContain('hint?.kind === "output"');
    expect(guardBlock).toContain("return;");
  });

  test("jobs.subscribe(paintJobs) passes the BackgroundJobStore's hint through (subscribe/emit both carry it)", () => {
    expect(tuiSourceF008).toContain("jobs.subscribe(paintJobs);");
  });

  // STRUCTURAL (kept as a text audit — shell-split P2). This only proves an
  // import statement's shape exists somewhere, which the TypeScript compiler
  // already guarantees is necessary for `paintJobs`'s
  // `hint?: BackgroundJobStoreHint` signature to compile at all — but it is
  // named in the inventory as one of the four to keep, so it is rewritten
  // rather than deleted. Scans every production file under src/tui/ (not just
  // tui-shell.ts), and tolerates any relative import depth
  // (`./background-job-session`, `../background-job-session`, ...) so it
  // keeps passing once the importing file moves during the god-file split.
  test("BackgroundJobStoreHint is imported from background-job-session somewhere under src/tui/", () => {
    const tuiFiles = listSourceFiles(join(import.meta.dir));
    expect(tuiFiles.length).toBeGreaterThan(0);
    const importPattern = /import\s*\{\s*BackgroundJobStore,\s*type BackgroundJobStoreHint\s*\}\s*from\s*["'](?:\.\.?\/)+background-job-session["']/;
    const importingFiles = tuiFiles.filter((file) => importPattern.test(readFileSync(file, "utf8")));
    expect(importingFiles.length).toBeGreaterThan(0);
  });
});

// --- F-003: the side-worker deps builder filters tools by risk==="read" AND
// excludes shell_job_kill by name. Flow 277 (P2): all four tests in this
// block now drive real exports (`SIDE_WORKER_DENIED_TOOL_NAMES`,
// `isToolAvailableToSideWorker`) directly — no more `readFileSync` of
// `tui-shell.ts` in this file. --------------------------------------------
describe("flow 173 F-003 — side-worker tool filter excludes shell_job_kill by name, keeps shell_job_output", () => {
  // Flow 173 F-003 P2 conversion: `SIDE_WORKER_DENIED_TOOL_NAMES` is already
  // exported (tui-shell.ts:314) specifically so callers like
  // `shell-task-tools.test.ts` can read it directly — this test used to
  // re-derive the same fact by re-parsing the source text. Reading the real
  // `Set` is immune to reformatting the literal array (a real historical
  // fragility here, since flow 266 already widened the array once).
  test("a module-level deny-list constant names shell_job_kill (not a risk-level change — AC6 is frozen)", () => {
    expect(SIDE_WORKER_DENIED_TOOL_NAMES.has("shell_job_kill")).toBe(true);
    // BOUNDARY: distinguishes a real deny-list from an always-true stub —
    // shell_task_output is deliberately NOT denied (its explicit `since`
    // cursor and "side" observer copy make it genuinely safe; see below).
    expect(SIDE_WORKER_DENIED_TOOL_NAMES.has("shell_task_output")).toBe(false);
  });

  // Flow 266: the three additions are the reason a side worker cannot end a
  // main-session task, block on one, or consume output the main session has
  // not seen — and the one omission is deliberate, because `shell_task_output`
  // takes an explicit cursor and its side-worker copy never marks a task
  // delivered.
  test("flow 266: the deny-list also covers kill/wait and the implicit-cursor read, but NOT shell_task_output", () => {
    for (const name of ["shell_job_kill", "shell_task_kill", "shell_task_wait", "shell_job_output"]) {
      expect(SIDE_WORKER_DENIED_TOOL_NAMES.has(name)).toBe(true);
    }
    // BOUNDARY: a stub that denied everything would pass the loop above but
    // fail here — shell_task_output must stay allowed.
    expect(SIDE_WORKER_DENIED_TOOL_NAMES.has("shell_task_output")).toBe(false);
  });

  // Flow 277 (P2): the filter's predicate is now the exported
  // `isToolAvailableToSideWorker` (`tui-shell.ts`, beside
  // `SIDE_WORKER_DENIED_TOOL_NAMES`) — driven directly instead of reading the
  // filter call site's source text. This was the fourth and last flow-173
  // F-003 test still coupled to `tui-shell.ts`'s text; the other three above
  // already import `SIDE_WORKER_DENIED_TOOL_NAMES` directly.
  test("isToolAvailableToSideWorker checks BOTH risk==='read' and the deny-list, not risk alone", () => {
    expect(isToolAvailableToSideWorker({ definition: { risk: "read", name: "read_file" } })).toBe(true);
    // BOUNDARY: risk alone is not the boundary — a denied, read-risk tool
    // must still be excluded (this is F-003's whole point: `shell_job_kill`
    // is risk:"read" but must never reach a side worker).
    expect(isToolAvailableToSideWorker({ definition: { risk: "read", name: "shell_job_kill" } })).toBe(false);
    // And a non-read-risk tool is excluded regardless of the deny-list.
    expect(isToolAvailableToSideWorker({ definition: { risk: "write", name: "read_file" } })).toBe(false);
  });

  // Flow 274 (agent bus P3, T7): `bus_send` is ALSO `risk: "read"`
  // (specification §7.1, AC8) — the exact "read-risk-but-actually-mutating"
  // shape this deny-list exists for (see `shell_job_kill` above). Without
  // this, a side worker's `risk === "read"` filter would happily hand it
  // `bus_send` and let it speak on the main session's bus identity.
  test("bus_send is denied by name; bus_list stays available (genuinely read-only)", () => {
    expect(SIDE_WORKER_DENIED_TOOL_NAMES.has("bus_send")).toBe(true);
    // BOUNDARY: bus_list must stay usable — an over-broad deny-list would
    // silently take away a genuinely read-only tool.
    expect(SIDE_WORKER_DENIED_TOOL_NAMES.has("bus_list")).toBe(false);
  });
});

// ===========================================================================
// Flow 179 — /search-provider bare-arg wizard (searchProviderWizardInTui)
// ===========================================================================
//
// Drives the REAL `searchProviderWizardInTui` (exported from tui-shell.ts)
// against a minimal fake `SearchProviderController` — configure/test/select
// spies plus a scripted `configurable()` list — so every case controls its
// outcome deterministically without touching the real search-config file the
// concrete class reads/writes. Navigation goes through the shell's own
// `onKeypress`-driven renderables, the same seam flow 109 established above:
// `SelectRenderable` via arrow keys + Enter, `InputRenderable` via typed text
// + Enter, Esc via the same `pressEscapeAndSettle` helper (the lone-ESC
// parser-timeout accommodation applies here too, since the wizard's own Esc
// handling goes through the identical `onKeypress` wrapper).
// Shared search-provider test fixtures (flow 179 T3 dispatch note): reused by
// both the flow 179 wizard describe block below and flow 180's
// `pickSearchProviderStep`/`selectSearchProviderAndReport` describe block
// further down (flow 180 T5) — hoisted to file scope, rather than duplicated
// per-block, once a second describe block needed the same fakes.
const SEARXNG_FIELDS: SearchFieldDescriptor[] = [
  { id: "baseUrl", label: "Base URL", required: true, defaultValue: "http://localhost" },
  { id: "port", label: "Port", required: true, defaultValue: "8080" },
];

const SEARXNG_DESCRIPTOR: SearchProviderDescriptor = {
  id: "searxng",
  displayName: "SearXNG",
  kind: "local",
  fields: SEARXNG_FIELDS,
  defaults: { baseUrl: "http://localhost", port: "8080" },
  credentialSchema: { required: false, secret: true },
  documentationUrl: "https://docs.searxng.org/admin/installation.html",
  capabilities: { localLoopback: true, supportsPublicationDate: true },
  testConnection: async () => ({ ok: true }),
  search: async () => ({ query: "", providerId: "searxng", results: [] }),
};

// Stands in for keyed zero-field remote providers (brave/tavily/exa
// in the real registry): 0 fields, a required credential. DuckDuckGo is also
// zero-field but has no credential.
const BRAVE_DESCRIPTOR: SearchProviderDescriptor = {
  id: "brave",
  displayName: "Brave Search API",
  kind: "remote",
  fields: [],
  defaults: {},
  credentialSchema: { required: true, label: "Brave Search API key", secret: true },
  documentationUrl: "https://api.search.brave.com/app/documentation",
  capabilities: { localLoopback: false, supportsPublicationDate: false },
  testConnection: async () => ({ ok: true }),
  search: async () => ({ query: "", providerId: "brave", results: [] }),
};

type SearchControllerCall =
  | { kind: "configure"; providerId: SearchProviderId; fields: Record<string, string>; credential: string | undefined }
  | { kind: "test"; providerId: SearchProviderId }
  | { kind: "select"; providerId: SearchProviderId };

/**
 * Minimal fake `SearchProviderController` (flow 179 T3 dispatch note):
 * records every configure/test/select call and lets each test script
 * `test()`'s result deterministically, rather than driving the real class
 * (which reads/writes the on-disk search-config file).
 */
function fakeSearchProviderController(opts: {
  providers: readonly SearchProviderDescriptor[];
  testResult?: () => SearchConnectionResult;
  selectResult?: SearchSelectionResult;
}): { controller: SearchProviderController; calls: SearchControllerCall[] } {
  const calls: SearchControllerCall[] = [];
  const fake = {
    configurable: (): readonly SearchProviderDescriptor[] => opts.providers,
    configure: (providerId: SearchProviderId, fields: Record<string, string>, credential?: string): void => {
      calls.push({ kind: "configure", providerId, fields, credential });
    },
    test: async (providerId: SearchProviderId): Promise<SearchConnectionResult> => {
      calls.push({ kind: "test", providerId });
      return (opts.testResult ?? (() => ({ ok: true })))();
    },
    select: async (providerId: SearchProviderId): Promise<SearchSelectionResult> => {
      calls.push({ kind: "select", providerId });
      return opts.selectResult ?? { ok: true };
    },
    // The wizard now drives the controller's one `connect()` operation; this
    // mirror keeps the recorded call sequence the same (configure -> test ->
    // select) so the AC6 assertions still describe the behaviour.
    connect: async (
      providerId: SearchProviderId,
      fields: Record<string, string>,
      credential?: string,
      options: { activate?: boolean; isCancelled?: () => boolean } = {},
    ) => {
      const descriptor = opts.providers.find((candidate) => candidate.id === providerId);
      fake.configure(providerId, { ...(descriptor?.defaults ?? {}), ...fields }, credential);
      const tested = await fake.test(providerId);
      if (!tested.ok) return { ok: false as const, reason: tested.reason ?? "transport-failed" };
      const cancelled = options.isCancelled?.() ?? false;
      const activate = options.activate !== false && !cancelled;
      const selected = activate ? await fake.select(providerId) : ({ ok: true } as const);
      return { ok: true as const, active: activate && selected.ok, servesPages: descriptor?.fetchPage !== undefined };
    },
  };
  // `SearchProviderController` is a concrete class with private fields, so
  // TS only structurally accepts a real instance — the fake above has every
  // PUBLIC member the wizard actually calls (configurable/configure/test/
  // select), so the cast is the standard escape for a class-typed fake.
  return { controller: fake as unknown as SearchProviderController, calls };
}

describe("flow 179 — /search-provider bare-arg wizard", () => {
  otuiTest("AC1/AC4: step 1 lists exactly configurable() providers; Esc at step 1 cancels with no controller calls", async () => {
    const otui = requireOtui();
    const { renderer, mockInput, flush, waitForFrame } = await otui.testing.createTestRenderer({ width: 100, height: 30 });
    const { controller, calls } = fakeSearchProviderController({ providers: [SEARXNG_DESCRIPTOR, BRAVE_DESCRIPTOR] });

    const done = searchProviderWizardInTui(otui.core, renderer, controller);
    const step1Frame = await waitForFrame(
      (frame) => frame.includes("searxng (SearXNG)") && frame.includes("brave (Brave Search API)"),
    );
    expect(step1Frame).toContain("Select a search provider");

    await pressEscapeAndSettle({ mockInput, flush });
    await done; // cancels: the wizard's promise resolves without mutating any state

    expect(calls).toEqual([]);
    renderer.destroy();
  });

  otuiTest("AC5: a 0-field provider (brave) skips the fields sub-step straight to the credential prompt", async () => {
    const otui = requireOtui();
    const { renderer, mockInput, flush, waitForFrame } = await otui.testing.createTestRenderer({ width: 100, height: 30 });
    const { controller, calls } = fakeSearchProviderController({ providers: [BRAVE_DESCRIPTOR] });

    const done = searchProviderWizardInTui(otui.core, renderer, controller);
    await waitForFrame((frame) => frame.includes("brave (Brave Search API)"));
    mockInput.pressEnter(); // brave is the only option
    await flush();

    const credentialFrame = await waitForFrame((frame) => frame.includes("Paste your"));
    expect(credentialFrame).toContain("Brave Search API key"); // credentialSchema.label, not a field prompt

    // Esc at step 2's FIRST sub-step (there are no fields, so credential is
    // first) returns to step 1 (AC5), rather than closing the modal.
    await pressEscapeAndSettle({ mockInput, flush });
    const step1Frame = await waitForFrame((frame) => frame.includes("brave (Brave Search API)"));
    expect(step1Frame).toContain("Select a search provider");

    // Esc at step 1 cancels the whole wizard (AC4).
    await pressEscapeAndSettle({ mockInput, flush });
    await done;

    expect(calls).toEqual([]);
    renderer.destroy();
  });

  otuiTest(
    "AC5: multi-field provider (searxng) walks both fields in order seeded with defaultValue; Esc steps back one sub-step at a time, then to step 1",
    async () => {
      const otui = requireOtui();
      const { renderer, mockInput, flush, waitForFrame } = await otui.testing.createTestRenderer({ width: 100, height: 30 });
      const { controller, calls } = fakeSearchProviderController({ providers: [SEARXNG_DESCRIPTOR] });

      const done = searchProviderWizardInTui(otui.core, renderer, controller);
      await waitForFrame((frame) => frame.includes("searxng (SearXNG)"));
      mockInput.pressEnter(); // searxng is the only option
      await flush();

      const baseUrlFrame = await waitForFrame((frame) => frame.includes("Base URL"));
      expect(baseUrlFrame).toContain("http://localhost"); // seeded with defaultValue
      mockInput.pressEnter(); // accept the default baseUrl
      await flush();

      const portFrame = await waitForFrame((frame) => frame.includes("Port"));
      expect(portFrame).toContain("8080"); // seeded with defaultValue
      mockInput.pressEnter(); // accept the default port
      await flush();

      await waitForFrame((frame) => frame.includes("Set as active provider"));

      // Esc at the toggle goes back one sub-step: the port field (not closing the modal).
      await pressEscapeAndSettle({ mockInput, flush });
      const portAgain = await waitForFrame((frame) => frame.includes("Port"));
      expect(portAgain).toContain("8080");

      // Esc at the port field goes back one sub-step: the base URL field.
      await pressEscapeAndSettle({ mockInput, flush });
      const baseUrlAgain = await waitForFrame((frame) => frame.includes("Base URL"));
      expect(baseUrlAgain).toContain("http://localhost");

      // Esc at step 2's FIRST sub-step returns to step 1 (AC5).
      await pressEscapeAndSettle({ mockInput, flush });
      const step1Frame = await waitForFrame((frame) => frame.includes("searxng (SearXNG)"));
      expect(step1Frame).toContain("Select a search provider");

      // Esc at step 1 cancels the whole wizard (AC4).
      await pressEscapeAndSettle({ mockInput, flush });
      await done;

      expect(calls).toEqual([]);
      renderer.destroy();
    },
  );

  otuiTest("AC6: success path with the active toggle set to Yes calls configure() -> test() -> select() with the provider id", async () => {
    const otui = requireOtui();
    const { renderer, mockInput, flush, waitForFrame } = await otui.testing.createTestRenderer({ width: 100, height: 30 });
    const { controller, calls } = fakeSearchProviderController({ providers: [SEARXNG_DESCRIPTOR] });

    const done = searchProviderWizardInTui(otui.core, renderer, controller);
    await waitForFrame((frame) => frame.includes("searxng (SearXNG)"));
    mockInput.pressEnter(); // searxng
    await flush();
    await waitForFrame((frame) => frame.includes("Base URL"));
    mockInput.pressEnter(); // accept default baseUrl
    await flush();
    await waitForFrame((frame) => frame.includes("Port"));
    mockInput.pressEnter(); // accept default port
    await flush();
    await waitForFrame((frame) => frame.includes("Set as active provider"));
    mockInput.pressEnter(); // "Yes" is the default-selected first option
    await flush();

    const successFrame = await waitForFrame((frame) => frame.includes("configured, tested, and set as active"));
    expect(successFrame).toContain("'searxng'");
    mockInput.pressEnter(); // close on success
    await flush();
    await done;

    // The exact call `/search-connect` already makes: `select(providerId)`.
    expect(calls).toEqual([
      { kind: "configure", providerId: "searxng", fields: { baseUrl: "http://localhost", port: "8080" }, credential: undefined },
      { kind: "test", providerId: "searxng" },
      { kind: "select", providerId: "searxng" },
    ]);
    renderer.destroy();
  });

  otuiTest("AC6: success path with the active toggle set to No calls configure() -> test(), never calls select()", async () => {
    const otui = requireOtui();
    const { renderer, mockInput, flush, waitForFrame } = await otui.testing.createTestRenderer({ width: 100, height: 30 });
    const { controller, calls } = fakeSearchProviderController({ providers: [SEARXNG_DESCRIPTOR] });

    const done = searchProviderWizardInTui(otui.core, renderer, controller);
    await waitForFrame((frame) => frame.includes("searxng (SearXNG)"));
    mockInput.pressEnter(); // searxng
    await flush();
    await waitForFrame((frame) => frame.includes("Base URL"));
    mockInput.pressEnter(); // accept default baseUrl
    await flush();
    await waitForFrame((frame) => frame.includes("Port"));
    mockInput.pressEnter(); // accept default port
    await flush();
    await waitForFrame((frame) => frame.includes("Set as active provider"));
    mockInput.pressArrow("down"); // move off "Yes" onto "No"
    mockInput.pressEnter();
    await flush();

    const successFrame = await waitForFrame((frame) => frame.includes("configured and tested successfully"));
    expect(successFrame).toContain("'searxng'");
    mockInput.pressEnter(); // close on success
    await flush();
    await done;

    expect(calls.map((call) => call.kind)).toEqual(["configure", "test"]);
    renderer.destroy();
  });

  otuiTest(
    "AC6/AC7: failure path shows the failure reason; Esc -> retry re-enters step 2 at the FIRST sub-step with previously entered values preserved as seeds",
    async () => {
      const otui = requireOtui();
      const { renderer, mockInput, flush, waitForFrame } = await otui.testing.createTestRenderer({ width: 100, height: 30 });
      const { controller, calls } = fakeSearchProviderController({
        providers: [SEARXNG_DESCRIPTOR],
        testResult: () => ({ ok: false, reason: "transport-failed" }),
      });

      const done = searchProviderWizardInTui(otui.core, renderer, controller);
      await waitForFrame((frame) => frame.includes("searxng (SearXNG)"));
      mockInput.pressEnter(); // searxng
      await flush();
      await waitForFrame((frame) => frame.includes("Base URL"));
      mockInput.pressEnter(); // accept default baseUrl
      await flush();
      await waitForFrame((frame) => frame.includes("Port"));
      await mockInput.typeText("9"); // cursor sits after the seeded "8080" -> "80809"
      mockInput.pressEnter();
      await flush();
      await waitForFrame((frame) => frame.includes("Set as active provider"));
      mockInput.pressArrow("down"); // "No" — keep this test focused on the failure/retry path
      mockInput.pressEnter();
      await flush();

      const failureFrame = await waitForFrame((frame) => frame.includes("test failed"));
      expect(failureFrame).toContain("connection validation failed");
      expect(failureFrame).toContain("Esc to go back and retry");

      await pressEscapeAndSettle({ mockInput, flush }); // "retry": re-enters step 2

      // Retry lands on the FIRST sub-step (base URL) — NOT the port field or
      // the toggle the user was last on.
      const retryFrame = await waitForFrame((frame) => frame.includes("Base URL"));
      expect(retryFrame).toContain("http://localhost");
      mockInput.pressEnter(); // accept baseUrl again
      await flush();

      const portRetryFrame = await waitForFrame((frame) => frame.includes("Port"));
      expect(portRetryFrame).toContain("80809"); // the previously entered value, preserved as the seed

      // Cleanly end the wizard: back out to step 1, then cancel.
      await pressEscapeAndSettle({ mockInput, flush }); // port -> base URL
      await pressEscapeAndSettle({ mockInput, flush }); // base URL -> step 1
      const step1Frame = await waitForFrame((frame) => frame.includes("searxng (SearXNG)"));
      expect(step1Frame).toContain("Select a search provider");
      await pressEscapeAndSettle({ mockInput, flush }); // cancel
      await done;

      expect(calls.filter((call) => call.kind === "test")).toHaveLength(1);
      expect(calls.filter((call) => call.kind === "configure")).toHaveLength(1);
      renderer.destroy();
    },
  );

  otuiTest(
    "AC6: a rate-limited provider says so — the one failure kind whose retry hint must not read as advice to retry",
    async () => {
      const otui = requireOtui();
      const { renderer, mockInput, flush, waitForFrame } = await otui.testing.createTestRenderer({ width: 100, height: 30 });
      const { controller } = fakeSearchProviderController({
        providers: [SEARXNG_DESCRIPTOR],
        testResult: () => ({ ok: false, reason: "rate-limited" }),
      });

      const done = searchProviderWizardInTui(otui.core, renderer, controller);
      await waitForFrame((frame) => frame.includes("searxng (SearXNG)"));
      mockInput.pressEnter(); // searxng is the only option
      await flush();
      await waitForFrame((frame) => frame.includes("Base URL"));
      mockInput.pressEnter(); // accept the default baseUrl
      await flush();
      await waitForFrame((frame) => frame.includes("Port"));
      mockInput.pressEnter(); // accept the default port
      await flush();
      await waitForFrame((frame) => frame.includes("Set as active provider"));
      mockInput.pressArrow("down"); // "No": this test is only about the wording
      mockInput.pressEnter();
      await flush();

      const failureFrame = await waitForFrame((frame) => frame.includes("test failed"));
      expect(failureFrame).toContain("rate limited");
      // The generic string is exactly what made a flagged egress address look
      // like a network fault, so this reason must not print it.
      expect(failureFrame).not.toContain("connection validation failed");

      // Back out cleanly: Esc on the failure screen retries (step 2's first
      // sub-step), Esc there returns to step 1, Esc at step 1 cancels.
      await pressEscapeAndSettle({ mockInput, flush });
      await waitForFrame((frame) => frame.includes("Base URL"));
      await pressEscapeAndSettle({ mockInput, flush });
      await waitForFrame((frame) => frame.includes("searxng (SearXNG)"));
      await pressEscapeAndSettle({ mockInput, flush });
      await done;

      renderer.destroy();
    },
  );

});

// --- flow 180 — tui-shell.ts bare `/search-connect` interactive picker
// (source-text audit) ----------------------------------------------------
//
// `launchTuiAgentShell` has no headless injection seam (same file-wide
// constraint the SLATE-2a/SLATE-3a/SLATE-15/flow 163 AC8/flow 173
// describe blocks above document and rely on) — its `/search-connect`
// branch (tui-shell.ts, inside the giant command-dispatch closure) cannot
// be driven through a real `otuiTest`/`mockInput`/`waitForFrame` pipeline
// from this file, so this is a source-text audit, following the exact
// precedent those blocks set.
//
// This does NOT mean the picker's interactive behavior (renders exactly
// the given provider list, Esc resolves `undefined`, selecting resolves
// the chosen descriptor) goes unproven: flow 180 T2 (commit 55a9997)
// reused `pickSearchProviderStep` UNCHANGED from flow 179 — the exact same
// function, only ever called here with a different `providers` argument
// (`selectable()` instead of `configurable()`) — and flow 179's own
// "AC1/AC4: step 1 lists exactly configurable() providers; Esc at step 1
// cancels with no controller calls" test (above) already drives that
// generic list/Esc/select behavior through the real SelectRenderable/
// onKeypress pipeline. Re-driving the same generic behavior here would
// duplicate that coverage without touching flow 179's own tests/code
// (out of scope per this flow's dispatch). What this audit proves instead
// is flow 180's actual NEW surface: the bare-arg WIRING around that
// reused function (which list it is called with, what happens with the
// Esc/selected result, the empty-list guard, and the args-given path
// staying byte-identical).
//
// Historical note: at T3 time (commit 71c28de), `pickSearchProviderStep`
// and `selectSearchProviderAndReport` were unexported, which forced this
// block to fall back to a source-text audit for their generic list/Esc/
// select behavior too. Flow 180 T5 (commit 2cba647) exported both — purely
// additive, the same pattern already used for `searchProviderWizardInTui`,
// `pickShellApproval`, `adaptiveSelectHeight`, `selectBoxHeight`, and
// `filterConnectedDetectedProviders` — and added the "flow 180 T5 —
// pickSearchProviderStep (real key-driven interaction)" and "flow 180 T5 —
// selectSearchProviderAndReport (real function invocation)" describe
// blocks below, which drive both functions through the real interactive
// pipeline instead of an audit. This block itself is intentionally left
// in place: it still proves flow 180's actual NEW surface — the bare-arg
// WIRING around the reused function — which this file still has no
// headless seam to drive interactively (same SLATE-2a/SLATE-3a/SLATE-15/
// flow 163 AC8/flow 173 constraint).
describe("flow 180 — tui-shell.ts /search-connect bare-arg picker wiring (source-text audit)", () => {
  const tuiSource = readFileSync(join(import.meta.dir, "tui-shell.ts"), "utf8");
  const branchIdx = tuiSource.indexOf('if (command.name === "/search-connect") {');
  const nextBranchIdx = tuiSource.indexOf('if (command.name === "/think")');
  const branchBlock = tuiSource.slice(branchIdx, nextBranchIdx);

  test("the /search-connect branch exists exactly once", () => {
    expect(branchIdx).toBeGreaterThanOrEqual(0);
    expect(tuiSource.indexOf('if (command.name === "/search-connect") {', branchIdx + 1)).toBe(-1);
  });

  test("AC1: bare-arg branch reads searchProviderController.selectable() (not configurable()) as the picker's candidate list", () => {
    expect(branchBlock).toContain("const selectable = searchProviderController.selectable();");
  });

  test("AC1: 1+ connected providers opens the picker via chrome.withOverlay(() => pickSearchProviderStep(otui, chrome, selectable))", () => {
    expect(branchBlock).toContain("chrome.withOverlay(() => pickSearchProviderStep(otui, chrome, selectable))");
  });

  test("AC3: an empty selectable() list shows the existing 'no connected providers' message and returns before the picker call", () => {
    const emptyGuardIdx = branchBlock.indexOf("if (selectable.length === 0) {");
    expect(emptyGuardIdx).toBeGreaterThanOrEqual(0);
    const pickerCallIdx = branchBlock.indexOf("pickSearchProviderStep(otui, chrome, selectable)");
    expect(pickerCallIdx).toBeGreaterThan(emptyGuardIdx); // the picker call textually follows the empty-guard block

    const emptyGuardBlock = branchBlock.slice(emptyGuardIdx, pickerCallIdx);
    expect(emptyGuardBlock).toContain("No connected search providers found. Run /search-provider first.");
    expect(emptyGuardBlock).toContain("return;");
    // Confirms the empty-guard's own body never reaches the picker call —
    // the only occurrence inside this slice would be a genuine wiring bug.
    expect(emptyGuardBlock).not.toContain("pickSearchProviderStep(otui, chrome, selectable)");
  });

  test("AC2: Esc (picked === undefined) returns before selectSearchProviderAndReport/select is ever called", () => {
    const pickedIdx = branchBlock.indexOf("const picked = await chrome.withOverlay");
    expect(pickedIdx).toBeGreaterThanOrEqual(0);
    const escGuardIdx = branchBlock.indexOf("if (picked === undefined) {", pickedIdx);
    expect(escGuardIdx).toBeGreaterThanOrEqual(0);
    const reportCallIdx = branchBlock.indexOf("selectSearchProviderAndReport(searchProviderController, io.onSystem, picked.id)");
    expect(reportCallIdx).toBeGreaterThan(escGuardIdx); // the report/select call textually follows the Esc guard

    const escGuardBlock = branchBlock.slice(escGuardIdx, reportCallIdx);
    expect(escGuardBlock).toContain("return;"); // Esc branch returns, skipping the call below entirely
  });

  test("AC2: selecting a provider in the picker routes through the shared selectSearchProviderAndReport(controller, onSystem, id) helper", () => {
    expect(branchBlock).toContain("await selectSearchProviderAndReport(searchProviderController, io.onSystem, picked.id);");
  });

  test("AC4: /search-connect <id> (args given) still resolves the id via configurable() and routes through the SAME shared helper", () => {
    const argsGivenIdx = branchBlock.indexOf("const normalizedProviderId = searchProviderController.configurable()");
    expect(argsGivenIdx).toBeGreaterThanOrEqual(0);
    const argsGivenBlock = branchBlock.slice(argsGivenIdx);
    expect(argsGivenBlock).toContain("Unknown provider '${providerId}'.");
    expect(argsGivenBlock).toContain("await selectSearchProviderAndReport(searchProviderController, io.onSystem, normalizedProviderId);");
  });

  test("AC5: /search-provider's own bare/args-given branches are untouched — this flow only wires /search-connect", () => {
    const searchProviderBranchIdx = tuiSource.indexOf('if (command.name === "/search-provider") {');
    expect(searchProviderBranchIdx).toBeGreaterThanOrEqual(0);
    expect(searchProviderBranchIdx).toBeLessThan(branchIdx); // /search-provider's branch precedes /search-connect's, unmoved
    const searchProviderBlock = tuiSource.slice(searchProviderBranchIdx, branchIdx);
    expect(searchProviderBlock).toContain("searchProviderWizardInTui(otui, chrome, searchProviderController)");
    // The wizard's own entry point is untouched by flow 180 — no picker/select wiring added here.
    expect(searchProviderBlock).not.toContain("selectSearchProviderAndReport");
  });
});

// --- flow 180 T5 — pickSearchProviderStep / selectSearchProviderAndReport,
// driven for real ------------------------------------------------------
//
// T3 (commit 71c28de) left these as source-text audits because neither
// function was exported. Flow 180 T5 exported both (purely additive — the
// same precedent as `searchProviderWizardInTui`, `pickShellApproval`,
// `adaptiveSelectHeight`, `selectBoxHeight`, and
// `filterConnectedDetectedProviders`, all exported in this file only for
// test access) so this block can drive them directly instead: the picker
// through the real `SelectRenderable`/`onKeypress` pipeline (same seam as
// flow 179's own describe block above, reusing its `fakeSearchProviderController`
// fixture), and the helper by calling the real exported function and
// inspecting the `onSystem` messages it actually emits.
//
// This does NOT touch the separate "flow 180 — tui-shell.ts /search-connect
// bare-arg picker wiring (source-text audit)" describe block above: that one
// covers the OUTER command-string dispatch inside `launchTuiAgentShell`'s
// closure, which still has no test seam in this file (unchanged precedent).
describe("flow 180 T5 — pickSearchProviderStep (real key-driven interaction)", () => {
  otuiTest("renders exactly the given providers; Enter resolves the picked descriptor", async () => {
    const otui = requireOtui();
    const { renderer, mockInput, flush, waitForFrame } = await otui.testing.createTestRenderer({ width: 100, height: 30 });
    const providers = [SEARXNG_DESCRIPTOR, BRAVE_DESCRIPTOR];

    const resultPromise = pickSearchProviderStep(otui.core, renderer, providers);
    const frame = await waitForFrame(
      (f) => f.includes("searxng (SearXNG)") && f.includes("brave (Brave Search API)"),
    );
    expect(frame).toContain("Select a search provider");

    mockInput.pressEnter(); // "searxng (SearXNG)" is the first/default-selected option
    await flush();
    const picked = await resultPromise;

    expect(picked).toEqual(SEARXNG_DESCRIPTOR);
    renderer.destroy();
  });

  otuiTest("Enter after moving down the list resolves the descriptor actually highlighted, not just the first one", async () => {
    const otui = requireOtui();
    const { renderer, mockInput, flush, waitForFrame } = await otui.testing.createTestRenderer({ width: 100, height: 30 });
    const providers = [SEARXNG_DESCRIPTOR, BRAVE_DESCRIPTOR];

    const resultPromise = pickSearchProviderStep(otui.core, renderer, providers);
    await waitForFrame((f) => f.includes("brave (Brave Search API)"));
    mockInput.pressArrow("down"); // move off searxng onto brave
    mockInput.pressEnter();
    await flush();
    const picked = await resultPromise;

    expect(picked).toEqual(BRAVE_DESCRIPTOR);
    renderer.destroy();
  });

  otuiTest("Esc resolves undefined (AC2 cancel path) with no descriptor picked", async () => {
    const otui = requireOtui();
    const { renderer, mockInput, flush, waitForFrame } = await otui.testing.createTestRenderer({ width: 100, height: 30 });
    const providers = [SEARXNG_DESCRIPTOR];

    const resultPromise = pickSearchProviderStep(otui.core, renderer, providers);
    await waitForFrame((f) => f.includes("searxng (SearXNG)"));
    await pressEscapeAndSettle({ mockInput, flush });
    const picked = await resultPromise;

    expect(picked).toBeUndefined();
    renderer.destroy();
  });
});

describe("flow 180 T5 — selectSearchProviderAndReport (real function invocation)", () => {
  test("calls controller.select(providerId) and emits the exact success message /search-connect <id> already used", async () => {
    const { controller, calls } = fakeSearchProviderController({ providers: [SEARXNG_DESCRIPTOR] });
    const messages: string[] = [];

    await selectSearchProviderAndReport(controller, (text) => messages.push(text), "searxng");

    expect(calls).toEqual([{ kind: "select", providerId: "searxng" }]);
    expect(messages).toEqual(["Search provider 'searxng' selected.\n"]);
  });

  test("failure/not-configured: emits the not-configured message and resolves without throwing", async () => {
    const { controller } = fakeSearchProviderController({
      providers: [SEARXNG_DESCRIPTOR],
      selectResult: { ok: false, reason: "not-configured" },
    });
    const messages: string[] = [];

    await expect(
      selectSearchProviderAndReport(controller, (text) => messages.push(text), "searxng"),
    ).resolves.toBeUndefined();

    expect(messages).toEqual(["Cannot select 'searxng': provider is not configured.\n"]);
  });

  test("failure/not-connected: emits the not-connected message with the retry hint and resolves without throwing", async () => {
    const { controller } = fakeSearchProviderController({
      providers: [SEARXNG_DESCRIPTOR],
      selectResult: { ok: false, reason: "not-connected" },
    });
    const messages: string[] = [];

    await expect(
      selectSearchProviderAndReport(controller, (text) => messages.push(text), "searxng"),
    ).resolves.toBeUndefined();

    expect(messages).toEqual([
      "Cannot select 'searxng': provider is not connected (run /search-provider searxng <params> to test).\n",
    ]);
  });

  test("failure/other reason: falls back to the generic reason message and resolves without throwing", async () => {
    // `SearchSelectionResult`'s public type only allows "not-configured" |
    // "not-connected", so the generic fallback branch is exercised the same
    // way the fake controller itself is faked: cast past the narrow type to
    // reach the defensive `else` branch in `selectSearchProviderAndReport`.
    const { controller } = fakeSearchProviderController({
      providers: [SEARXNG_DESCRIPTOR],
      selectResult: { ok: false, reason: "quota-exceeded" } as unknown as SearchSelectionResult,
    });
    const messages: string[] = [];

    await expect(
      selectSearchProviderAndReport(controller, (text) => messages.push(text), "searxng"),
    ).resolves.toBeUndefined();

    expect(messages).toEqual(["Cannot select 'searxng': quota-exceeded.\n"]);
  });

  test("no onSystem callback provided: still resolves without throwing", async () => {
    const { controller } = fakeSearchProviderController({ providers: [SEARXNG_DESCRIPTOR] });

    await expect(selectSearchProviderAndReport(controller, undefined, "searxng")).resolves.toBeUndefined();
  });
});

// The complete OpenTUI REPL is not mountable under the unit harness. As with
// the nearby /goal and exit coverage, this pins the lifecycle wiring here while
// the provider/wiki suites exercise the cancellable work itself.
describe("flow 219 — foreground operation lifecycle wiring (source-text audit)", () => {
  const source = readFileSync(join(import.meta.dir, "tui-shell.ts"), "utf8");

  test("normal turns and in-process wiki work use one identity-safe foreground owner", () => {
    expect(source.includes("foregroundOperation")).toBe(true);
    expect(source.includes("mainTurnAbortController")).toBe(false);
    // PR #720 review item 2: the main turn's `runAgentTurn` call now passes
    // `turnSignal` — `foregroundOperation.signal` CAPTURED just above the
    // call (and reused after settle by the turn guard's deferred
    // continuation, where `foregroundOperation.signal` itself would throw) —
    // rather than reading `foregroundOperation.signal` inline at the call
    // site. Assert both halves: the capture is `foregroundOperation.signal`,
    // and the call site passes that same binding.
    const start = source.indexOf("const turnSignal = foregroundOperation.signal;");
    const end = source.indexOf("const accepted = settleForegroundOperation(foregroundOperation, operation);", start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    const turn = source.slice(start, end);
    expect(turn).toContain("signal: turnSignal,");
    expect(turn).toMatch(/turnSignal\.aborted \? Promise\.resolve\(\) : runAgentTurn\([\s\S]{0,250}signal:\s*turnSignal/);
    expect(source).toMatch(/wikiEnrich\([\s\S]{0,500}signal:\s*foregroundOperation\.signal/);
  });

  test("Force delegates the cancel-settle-dispatch rules to the seam instead of repeating them here", () => {
    // This assertion used to spell out the whole handoff — cancel, enqueue,
    // await settlement, take, run — by matching regexes in a 1400-character
    // window. Review deleted the `if (!waitsForSettlement) return;` guard from
    // the middle of that window and every one of those matches still held,
    // along with all 101 tests in this file. A source-text audit cannot see a
    // rule that has been removed from between the lines it matches.
    //
    // So the rules moved into `forceForegroundQueueItem`, where
    // foreground-operation.test.ts drives them with two overlapping Force
    // presses and fails when the guard goes. What is left for an audit to say
    // is the one thing execution cannot check from here: that this shell calls
    // the tested function rather than growing its own copy of the logic.
    const start = source.indexOf("const forceMainQueue =");
    expect(start).toBeGreaterThanOrEqual(0);
    const block = source.slice(start, start + 1_400);
    expect(block).toContain("turnLoop.replaceQueue(removeMainQueueItem(turnLoop.queue, index))");
    expect(block).toContain("forceForegroundQueueItem(foregroundOperation, forceHandoff, item");
    // The reimplementation guard: these belong to the seam now, and their
    // reappearance here means the logic was copied back.
    expect(block).not.toContain("forceHandoff.takeAfterSettlement()");
    expect(block).not.toMatch(/await\s+runAfterForegroundSettlement/);
  });
  test("a disposed or aborted wiki-enrichment rejection returns before catch-side UI work", () => {
    const errorText = source.indexOf("wiki enrich failed:");
    expect(errorText).toBeGreaterThanOrEqual(0);
    const catchBlock = source.slice(Math.max(0, errorText - 500), errorText + 300);
    expect(catchBlock).toMatch(
      /if \(foregroundOperation\.signal\.aborted \|\| foregroundOperation\.isDisposed\) return;[\s\S]{0,200}stopBusy\(\)/,
    );
  });
  test("wiki finalization delegates abort-versus-disposal cleanup to the behavioral lifecycle seam", () => {
    expect(source).toContain("finalizeWikiForegroundOperation(");
  });

  test("busy exit and renderer destruction cancel before disposal and cannot drain queued work afterwards", () => {
    const busyExit = source.slice(source.indexOf('case "exit": {'), source.indexOf('case "exit": {') + 1_200);
    const onDestroy = source.slice(source.indexOf("onDestroy: () => {"), source.indexOf("onDestroy: () => {") + 1_200);
    expect(busyExit).toMatch(/foregroundOperation\.cancel\(/);
    // Flow 277: the teardown itself is now one call (`performSlateExit`, in
    // `shell-exit.ts`), so that is the anchor. The property is unchanged —
    // cancel/dispose run synchronously BEFORE the async teardown starts, so
    // nothing queued can drain into a session that is already closing.
    expect(busyExit.indexOf("foregroundOperation.cancel(")).toBeLessThan(
      busyExit.indexOf("await performSlateExit({"),
    );
    expect(onDestroy).toMatch(/foregroundOperation\.cancel\(/);
    expect(onDestroy).toMatch(/foregroundOperation\.dispose\(\)|foregroundOperation\.destroy\(\)/);
  });
});

// --- flow 265 AC7/AC8 — TUI completion wake (source-text audit) ----------
//
// RED: none of this wiring exists yet. The complete OpenTUI REPL is not
// mountable under the unit harness (see the foreground-operation audit block
// directly above, which states the same limitation), so the wake GUARD and the
// operator-first ordering are pinned here as source text. The behaviour that
// does have a seam — exactly-once draining, the message shape, the round
// boundary and `hold` — is proven by execution in
// `background-job-registry.test.ts` and `agent-task-notification.test.ts`.
//
// PINNED SHAPE (task-implementer builds exactly this):
//   1. The registry's `.onCompletion(...)` starts a turn ONLY when the shell is
//      idle: no foreground operation active and the operator queue empty.
//   2. That turn carries `origin: "task-notification"`.
//   3. The settle handlers keep draining the operator queue FIRST — a queued
//      operator message always beats a pending notification.
//   4. Consecutive auto-wakes are capped via `resolveMaxAutoWake`, reset to 0
//      by any operator line.
describe("flow 265 AC7/AC8 — TUI wakes on a task completion only when idle (source-text audit)", () => {
  const wakeSource = readFileSync(join(import.meta.dir, "tui-shell.ts"), "utf8");

  test("the TUI subscribes to registry completions", () => {
    expect(wakeSource).toContain(".onCompletion(");
  });

  test("the wake is guarded by no foreground operation AND an empty operator queue", () => {
    const start = wakeSource.indexOf(".onCompletion(");
    expect(start).toBeGreaterThanOrEqual(0);
    const block = wakeSource.slice(start, start + 1_600);
    // Idle means both: nothing running in the foreground, nothing queued.
    expect(block).toMatch(/chrome\.isBusy\(\)|foregroundOperation/);
    expect(block).toContain("turnLoop.queue.length === 0");
  });

  test("a notification-started turn is marked with origin: 'task-notification'", () => {
    // Flow 274 T7: `runLine`'s `origin` param widened to also carry
    // `"bus-message"`, and the pass-through into `runAgentTurn`'s options
    // collapsed from a literal `origin: "task-notification" as const` to a
    // shorthand `{ origin }` (any non-"operator" origin, including
    // "bus-message", flows through the same way) — so the literal call site
    // that actually STARTS a task-notification turn (`runLine("",
    // "task-notification")`) is what still proves this, not a literal
    // `origin: "task-notification"` key/value pair in the pass-through.
    expect(wakeSource).toContain('runLine("", "task-notification")');
    expect(wakeSource).toMatch(/origin === "operator" \? \{\} : \{ origin \}/);
  });

  test("the settle handler still drains a queued operator item before anything else", () => {
    // The existing operator-first drain must survive: a queued message is the
    // real next step and beats a pending notification.
    expect(wakeSource).toContain("forced: forceHandoff,");
    const drain = readFileSync(join(import.meta.dir, "main-queue.ts"), "utf8");
    expect(drain).toContain("deps.forced.takeNext() ?? deps.queue().shift()");
  });

  test("consecutive auto-wakes are capped and the counter is reset by operator input", () => {
    expect(wakeSource).toContain("resolveMaxAutoWake");
    expect(wakeSource).toMatch(/[Aa]utoWake[A-Za-z]*\s*=\s*0/);
  });
});

// --- flow 268 T8/AC14: next-step suggestion abort/cancel/sanitize wiring
// (source-text audit) --------------------------------------------------------
//
// `suggestNextStep` lives inside `launchTuiAgentShell`'s closure with no
// headless injection seam (same limitation the SLATE-2a/SLATE-3a/flow 265
// audits above document for this same function) — there is no way to drive a
// real `runModelTurn` call and assert on `chrome.showSuggestion` from this
// file. The behavior that CAN be driven directly is covered elsewhere:
//   - `next-step-suggestion.test.ts` exercises `sanitizeNextStepSuggestion`
//     and `NextStepSuggestionGate` (the abort-controller helper) in
//     isolation — supersede-on-start, cancel-aborts-the-signal,
//     isCurrent()-goes-false, and the combined timeout signal.
//   - `shell-chrome.test.ts` exercises the composer-side behavior directly
//     against a real mounted chrome: bare Enter on an empty composer no
//     longer submits an active suggestion, Tab/Right still accepts it, and
//     `onComposerActivity` fires on typing (including while no suggestion is
//     shown, which is the seam a caller uses to cancel a request still in
//     flight).
// This block only proves tui-shell.ts actually WIRES those two pieces
// together the way the AC requires, following the same "verify both sides by
// grep, don't assume symmetry" precedent as every audit above.
describe("flow 268 T8/AC14 — next-step suggestion abort/cancel/sanitize wiring (source-text audit)", () => {
  const nextStepSource = readFileSync(join(import.meta.dir, "tui-shell.ts"), "utf8");

  test("suggestNextStep uses currentSel, not the start-time sel", () => {
    const start = nextStepSource.indexOf("const suggestNextStep = async ()");
    expect(start).toBeGreaterThanOrEqual(0);
    const block = nextStepSource.slice(start, start + 1_200);
    expect(block).toContain("provider: currentSel.provider");
    expect(block).toContain("model: currentSel.model");
    expect(block).not.toMatch(/provider:\s*sel\.provider/);
    expect(block).not.toMatch(/model:\s*sel\.model/);
  });

  test("suggestNextStep starts a suggestionGate request and passes its combined signal", () => {
    const start = nextStepSource.indexOf("const suggestNextStep = async ()");
    expect(start).toBeGreaterThanOrEqual(0);
    const block = nextStepSource.slice(start, start + 1_200);
    expect(block).toContain("suggestionGate.start()");
    expect(block).toContain("signal,");
  });

  test("a late/superseded reply is never shown: isCurrent() and credentialAvailable are both checked before showSuggestion", () => {
    const start = nextStepSource.indexOf("const suggestNextStep = async ()");
    const showIndex = nextStepSource.indexOf("chrome.showSuggestion(", start);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(showIndex).toBeGreaterThan(start);
    const guardBlock = nextStepSource.slice(start, showIndex);
    expect(guardBlock).toContain("!isCurrent()");
    expect(guardBlock).toContain("result.credentialAvailable");
  });

  test("the reply is sanitized through the exported pure helper before it can reach showSuggestion", () => {
    const start = nextStepSource.indexOf("const suggestNextStep = async ()");
    const showIndex = nextStepSource.indexOf("chrome.showSuggestion(", start);
    const guardBlock = nextStepSource.slice(start, showIndex);
    expect(guardBlock).toContain("sanitizeNextStepSuggestion(result.text)");
    // Flow 277: this used to pin the ENTIRE import statement, character for
    // character. Adding `buildNextStepPrompt` to the same import broke it —
    // an assertion about where the sanitizer comes from, failed by a symbol
    // it does not mention. Match the binding, not the line.
    expect(nextStepSource).toMatch(
      /import \{[^}]*\bsanitizeNextStepSuggestion\b[^}]*\} from "\.\/next-step-suggestion";/,
    );
  });

  test("a dispatched line cancels the suggestion gate before routing", () => {
    const runLineStart = nextStepSource.indexOf("const runLine = (\n");
    const bodyStart = nextStepSource.indexOf("): void => {", runLineStart);
    const dispatchStart = nextStepSource.indexOf("if (chrome.isBusy()) {", bodyStart);
    expect(runLineStart).toBeGreaterThanOrEqual(0);
    expect(bodyStart).toBeGreaterThan(runLineStart);
    expect(dispatchStart).toBeGreaterThan(bodyStart);
    expect(nextStepSource.slice(runLineStart, bodyStart)).toContain(
      'origin: "operator" | "task-notification" | "bus-message" | "agent-message" = "operator"',
    );

    // Empty lines and drafts held during a session switch are not dispatched.
    // Once past these guards, even busy and slash dispatch cancel the suggestion.
    const beforeDispatch = nextStepSource.slice(bodyStart + "): void => {".length, dispatchStart);
    const withoutComments = beforeDispatch.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "");
    const cancellation = withoutComments.indexOf('suggestionGate.cancel("new turn started");');
    expect(cancellation).toBeGreaterThan(withoutComments.indexOf("if (sessionTransferInProgress &&"));
    expect(withoutComments).toMatch(
      /suggestionGate\.cancel\("new turn started"\);\s*const fromHub/,
    );
  });

  test("composer activity (typing) is wired to cancel the suggestion gate", () => {
    expect(nextStepSource).toContain(
      'chrome.onComposerActivity(() => suggestionGate.cancel("composer activity"));',
    );
  });
});

// --- flow 268 T16 (AC11): tui-shell.ts /reasoning wiring -------------------
//
// `launchTuiAgentShell` has no headless injection seam for its command
// switch (see the SLATE-2a/SLATE-3a/SLATE-15 audits above — same file, same
// reasoning: "a giant closure inline ... with no headless test harness"), so
// this is a source-text audit following that exact precedent. The RESOLVER
// (`resolveReasoningEffort`/`describeReasoningEffortSource`) and each
// adapter's clamp are proven directly in `commands/agent.test.ts` and the
// per-provider `*-reasoning.test.ts` files; this block only proves the TUI
// surface actually wires a `/reasoning` command in.
describe("flow 268 T16 — tui-shell.ts /reasoning wiring (source-text audit)", () => {
  const reasoningSource = readFileSync(join(import.meta.dir, "tui-shell.ts"), "utf8");
  const fnStartReasoning = reasoningSource.indexOf("export async function launchTuiAgentShell(opts: {");
  const fnBodyReasoning = reasoningSource.slice(fnStartReasoning);
  const branchIndex = fnBodyReasoning.indexOf('command.name === "/reasoning"');
  // Flow 374: the logic lives in `runReasoningCommand`, shared with the
  // `/settings` buttons; the slash branch only calls it.
  const handlerIndex = fnBodyReasoning.indexOf("const runReasoningCommand = (wanted: string): void => {");
  const branchBlock = fnBodyReasoning.slice(handlerIndex, handlerIndex + 2_400);

  test("the command switch has a /reasoning branch that runs the shared handler", () => {
    expect(branchIndex).toBeGreaterThanOrEqual(0);
    expect(handlerIndex).toBeGreaterThanOrEqual(0);
    expect(fnBodyReasoning.slice(branchIndex, branchIndex + 1_600)).toContain("runReasoningCommand(");
  });

  test("no arg shows the resolved effort and its source via describeReasoningEffortSource", () => {
    expect(branchBlock).toContain("describeReasoningEffortSource(");
    expect(branchBlock).toContain("sessionOverride: reasoningOverride");
  });

  test("an invalid level is rejected via isReasoningEffortLevel before anything is mutated", () => {
    expect(branchBlock).toContain("isReasoningEffortLevel(wanted)");
  });

  // Since the remote-session prototype a valid level goes through the shared `executeReasoningCommand`, which hands
  // `wanted` unchanged to this closure's own commit as `effort` (pinned by the behaviour test below); the commit does
  // the three things the next tests name, synchronously, before the confirmation line.
  const commitHead = "executeReasoningCommand(wanted, { current: deps.reasoningEffort, commit: (effort) => {";
  const commitIndex = branchBlock.indexOf(commitHead);
  const commitBlock = commitIndex < 0 ? "" : branchBlock.slice(commitIndex, branchBlock.indexOf("} });", commitIndex));

  test("a valid level runs the shared executeReasoningCommand with this shell's commit, before it is confirmed", () => {
    expect(commitIndex).toBeGreaterThan(branchBlock.indexOf("isReasoningEffortLevel(wanted)"));
    expect(commitIndex).toBeLessThan(branchBlock.indexOf("io.onSystem?.(`Reasoning effort: ${wanted}\\n`);"));
  });

  test("executeReasoningCommand commits a valid level unchanged, once, and never an invalid or empty one", () => {
    const committed: string[] = [];
    for (const wanted of ["high", "nonsense", ""]) {
      executeReasoningCommand(wanted, { current: "off", commit: (effort) => { committed.push(effort); } });
    }
    expect(committed).toEqual(["high"]);
  });

  test("a valid level mutates the live deps immediately (no rebuild needed for the next turn)", () => {
    expect(commitBlock).toContain("deps.reasoningEffort = effort;");
  });

  // Flow 550 (review testing-practices F-002): only a level marked `session` outranks the model's own default in the
  // next request. There is no headless TUI harness, so the mark is pinned here; the readline shell and ACP pin the
  // same mark through the request the next turn sends (shell-agent-repl.test.ts, shell-providers.test.ts).
  test("a valid level is marked as the session's own, so it outranks the model's own default", () => {
    expect(commitBlock).toContain('deps.reasoningEffortSource = "session";');
  });

  test("the /settings row reads the model the next turn runs, so it shows that model's own default when it wins", () => {
    const loader = fnBodyReasoning.slice(fnBodyReasoning.indexOf("const loadSettingsRows = async (): Promise<SettingRow[]> =>"));
    expect(loader.slice(0, 1_200)).toContain("reasoningModel: reasoningCommandModelOf(deps),");
  });

  test("a valid level is threaded to commands/shell.ts via opts.setReasoningOverride, for a later /model rebuild", () => {
    expect(commitBlock).toContain("opts.setReasoningOverride?.(effort);");
  });

  test("a valid level is persisted to ShellConfig, so it survives a restart", () => {
    expect(commitBlock).toContain("saveShellConfig({ reasoningEffort: effort });");
  });

  // Flow 550 (AC7): the stale "configured in llm-providers.json ... no effect" note is gone; the line comes from the
  // shared report the readline shell and ACP also use, built from the live deps: the provider, model and profile
  // store the next turn uses, so the line is what that provider sends.
  test("a set level reports what the current model gets, through the shared report, not the stale note", () => {
    expect(branchBlock).toContain("reasoningCommandReport(reasoningCommandModelOf(deps))");
    expect(branchBlock).toContain("report.setLines(wanted, { saved: true })");
    expect(branchBlock).not.toMatch(/no effect for it/);
    expect(branchBlock).not.toContain("llm-providers.json");
  });

  test("with no argument the model's own default is offered as the model tier, then the support line follows", () => {
    expect(branchBlock).toContain("modelDefault: report.ownDefault()");
    expect(branchBlock).toContain("report.supportLine(described.effort)");
  });

  test("/reasoning is registered AGENT_ONLY in the shared slash-command registry", () => {
    const chatCommands = commandsForMode("chat").map((c) => c.name);
    const agentCommands = commandsForMode("agent").map((c) => c.name);
    expect(agentCommands).toContain("/reasoning");
    expect(chatCommands).not.toContain("/reasoning");
  });
});

// --- flow 268 T17 (AC16): tui-shell.ts /think display-mode wiring ----------
//
// Same source-text-audit precedent as the T16 block above (no headless
// injection seam for the command switch); `attachBlockIo`'s registration/
// preview/expand/hide LOGIC is proven directly by the headless
// `mountBlockHarness` tests above, and `parseThinkDisplayMode`/
// `formatReasoning*` are proven in `reasoning-display.test.ts`. This block
// only proves the TUI surface actually wires the three new `/think` args to
// those, in addition to keeping the pre-existing toggle branch reachable.
describe("flow 268 T17 — tui-shell.ts /think display-mode wiring (source-text audit)", () => {
  const thinkSource = readFileSync(join(import.meta.dir, "tui-shell.ts"), "utf8");
  const fnStartThink = thinkSource.indexOf("export async function launchTuiAgentShell(opts: {");
  const fnBodyThink = thinkSource.slice(fnStartThink);
  const branchIndex = fnBodyThink.indexOf('command.name === "/think"');
  // Flow 374: the logic lives in `runThinkCommand`, shared with the `/settings`
  // buttons; the slash branch only calls it.
  const handlerIndex = fnBodyThink.indexOf("const runThinkCommand = (arg: string): void => {");
  const branchBlock = fnBodyThink.slice(handlerIndex, handlerIndex + 1_600);

  test("the command switch has a /think branch that runs the shared handler", () => {
    expect(branchIndex).toBeGreaterThanOrEqual(0);
    expect(handlerIndex).toBeGreaterThanOrEqual(0);
    expect(fnBodyThink.slice(branchIndex, branchIndex + 300)).toContain("runThinkCommand(");
  });

  test("a recognized mode arg is parsed via parseThinkDisplayMode before anything is mutated", () => {
    expect(branchBlock).toContain("parseThinkDisplayMode(arg)");
  });

  test("a recognized mode arg mutates the live thinkDisplayMode and persists it to ShellConfig", () => {
    expect(branchBlock).toContain("thinkDisplayMode = mode");
    expect(branchBlock).toContain("saveShellConfig({ thinkDisplay: mode })");
  });

  test("an unrecognized non-empty arg (other than the legacy 'collapse') is rejected with the mode list", () => {
    expect(branchBlock).toContain('arg !== "collapse"');
    expect(branchBlock).toContain("THINK_DISPLAY_MODES.join");
  });

  test("bare /think and /think collapse fall through to the pre-existing toggleNewestBlock behaviour", () => {
    expect(branchBlock).toContain('toggleNewestBlock("thought")');
  });

  test("attachBlockIo is wired with a live thinkDisplayMode getter, read fresh (not captured) per round", () => {
    expect(fnBodyThink).toContain("() => thinkDisplayMode");
  });

  test("thinkDisplayMode is loaded from ShellConfig at session start via resolveThinkDisplayMode", () => {
    expect(fnBodyThink).toContain("resolveThinkDisplayMode(loadShellConfig().thinkDisplay)");
  });
});

// --- /resume rebinds the slate to the resumed session -------------------
//
// `resumeSessionInteractive` (behind `/resume` and `/sessions`) used to swap
// `liveSession` through `applyOpened` and leave `slateSession` alone, so every
// slate read and write after a resume still went to the session the operator
// had left. Startup and `/new`/`/clear` rebuilt the ref; `/resume` did not.
describe("session switch rebinds the slate (/resume, /sessions)", () => {
  const tuiSource = readFileSync(join(import.meta.dir, "tui-shell.ts"), "utf8");
  const fnBody = tuiSource.slice(tuiSource.indexOf("export async function launchTuiAgentShell(opts: {"));

  test("resumeSessionInteractive rebinds the slate after it applies the resumed session", () => {
    const start = fnBody.indexOf("const resumeSessionInteractive = async (target?: SessionSummary): Promise<void> => sessionSwitches.run(async (signal) => {");
    expect(start).toBeGreaterThanOrEqual(0);
    const block = fnBody.slice(start, fnBody.indexOf("\n    };\n", start));
    const applied = block.indexOf("applyOpened(opened);");
    expect(applied).toBeGreaterThanOrEqual(0);
    expect(block.indexOf("bindSlateToLiveSession();", applied)).toBeGreaterThan(applied);
  });

  test("resumeSessionInteractive refreshes the workspace sidebar from the rebound slate", () => {
    const start = fnBody.indexOf("const resumeSessionInteractive = async (target?: SessionSummary): Promise<void> => sessionSwitches.run(async (signal) => {");
    const block = fnBody.slice(start, fnBody.indexOf("\n    };\n", start));
    const bound = block.indexOf("bindSlateToLiveSession();");
    expect(bound).toBeGreaterThanOrEqual(0);
    // refreshWorkspaceSidebar reads slateSession.dir, so it must run after the rebind.
    expect(block.indexOf("void refreshWorkspaceSidebar();", bound)).toBeGreaterThan(bound);
  });

  test("every session switch builds its slate ref through bindSlateToLiveSession, none by hand", () => {
    expect(fnBody).not.toMatch(/slateSession = \{/);
    // startup, /new|/clear, /resume|/sessions
    expect(fnBody.split("bindSlateToLiveSession();").length - 1).toBe(3);
  });

  test("resuming from session A to B sends slate writes to B's dir and leaves A's slate alone", async () => {
    const dataDir = await mkdtemp(join(tmpdir(), "keryx-tui-resume-data-"));
    const cwd = await mkdtemp(join(tmpdir(), "keryx-tui-resume-cwd-"));
    try {
      const b = openSession({ cwd, dataDir }).handle;
      const a = openSession({ cwd, dataDir }).handle;
      expect(a.dir).not.toBe(b.dir);

      // Working in A: the first action turn opens A's slate and records a touch.
      let slateSession = freshSlateSessionRef(a.dir, cwd);
      await ensureSlateOpened(slateSession, () => "attempt-a");
      await recordSlateTouch(slateSession.dir, ["src/a.ts"]);

      // /resume B, then the next action turn in B.
      const resumed = openSession({ cwd, dataDir, resumeId: b.summary.id });
      expect(resumed.handle.dir).toBe(b.dir);
      slateSession = freshSlateSessionRef(resumed.handle.dir, cwd);
      expect(slateSession.dir).toBe(b.dir);
      expect(slateSession.opened).toBe(false);
      await ensureSlateOpened(slateSession, () => "attempt-b");
      await recordSlateTouch(slateSession.dir, ["src/b.ts"]);

      expect((await readSlate(b.dir))?.anchors.touched).toEqual(["src/b.ts"]);
      expect((await readSlate(a.dir))?.anchors.touched).toEqual(["src/a.ts"]);
    } finally {
      await rm(dataDir, { recursive: true, force: true });
      await rm(cwd, { recursive: true, force: true });
    }
  });
});

// --- light-palette readability (the /theme report) --------------------------
//
// Report: with a light theme the text colour is light, so it is invisible on a
// light background — and the bright cyan for commands in the feed looks
// especially bad. Two independent causes, both asserted here as CONTRAST against
// the colour actually painted behind each span, so a change that merely compiles
// cannot pass:
//
//   1. `otui.cyan`/`otui.yellow`/… are OpenTUI's FIXED hexes (#00FFFF, #FFFF00):
//      1.15:1 and 1.02:1 against grokday's #f5f5f5 — painted but unreadable.
//   2. Text with no `fg` at all is drawn in the TERMINAL's default foreground,
//      which stays light on a dark terminal over keryx's own light background.
//
// `src/capability/tui-theme.test.ts` bans (1) statically across the runtime tree;
// this is the behavioural half, on the REAL chrome and the REAL io wiring.

/** `#rrggbb` → the `[r,g,b,a]` form `captureSpans()` reports. */
function rgbaOf(hex: string): [number, number, number, number] {
  const channels = [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16));
  return [channels[0] ?? 0, channels[1] ?? 0, channels[2] ?? 0, 255];
}

/** WCAG relative luminance of a `captureSpans()` colour tuple. */
function rgbaLuminance(rgba: readonly number[]): number {
  const linear = [0, 1, 2].map((index) => {
    const value = (rgba[index] ?? 0) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (linear[0] ?? 0) + 0.7152 * (linear[1] ?? 0) + 0.0722 * (linear[2] ?? 0);
}

/** WCAG contrast ratio between two `captureSpans()` colour tuples. */
function rgbaContrast(a: readonly number[], b: readonly number[]): number {
  const [light, dark] = [rgbaLuminance(a), rgbaLuminance(b)].sort((x, y) => y - x);
  return ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05);
}

otuiTest("light theme (grokday): feed and chrome text is theme-coloured and readable, never a fixed ANSI hex", async () => {
  const otui = requireOtui();
  const previous = getThemeId();
  applyThemeId("grokday", "light");
  try {
    const light = getTheme();
    const setup = await otui.testing.createTestRenderer({ width: 100, height: 26 });
    // Mirrors `paintRendererBackground`: the frame is cleared with the theme's own
    // bg, so every assertion below is against #f5f5f5 and NOT against a default
    // black that would make any foreground look readable.
    setup.renderer.setBackgroundColor(light.bg);
    const chrome = await createShellChrome(otui.core, setup.renderer, {
      title: "keryx · agent",
      status: "s/m",
      footerHint: "/ commands",
      placeholder: "ask keryx",
      commands: commandsForMode("agent"),
    });
    const io = createTuiAgentIo(otui.core, setup.renderer, chrome.transcript);
    io.onToolCall?.("read_file", '{"path":"src/tui/theme.ts"}');
    io.onSystem?.("◇ a system notice");
    chrome.setStatus("↑1.2K ↓340");
    appendUserEcho(otui.core, setup.renderer, chrome.transcript, { id: "echo-1", line: "/theme grokday" });
    await setup.flush();

    const spans = setup.captureSpans();
    const spanFor = (needle: string): { fg: number[]; bg: number[] } | undefined => {
      for (const line of spans.lines) {
        for (const span of line.spans) {
          if (span.text.includes(needle)) {
            return { fg: span.fg.toInts(), bg: span.bg.toInts() };
          }
        }
      }
      return undefined;
    };

    // The reported one: the tool-call marker that used to BE `otui.cyan`.
    const tool = spanFor("⚙ read_file");
    expect(tool).toBeDefined();
    if (tool !== undefined) {
      expect(tool.bg).toEqual(rgbaOf(light.bg)); // really on the light canvas
      expect(tool.fg).not.toEqual(rgbaOf("#00ffff"));
      expect(tool.fg).toEqual(rgbaOf(light.tool));
      expect(rgbaContrast(tool.fg, tool.bg)).toBeGreaterThanOrEqual(3);
    }

    // A dim/secondary line: it had no `fg` before, so the terminal's own default
    // (white) was what landed on keryx's #f5f5f5.
    const notice = spanFor("◇ a system notice");
    expect(notice).toBeDefined();
    if (notice !== undefined) {
      expect(notice.fg).not.toEqual(rgbaOf("#ffffff"));
      expect(notice.fg).toEqual(rgbaOf(light.muted));
      expect(rgbaContrast(notice.fg, notice.bg)).toBeGreaterThanOrEqual(3);
    }

    // The operator echo in the feed — the other half of the same report.
    const echo = spanFor("❯ /theme grokday");
    expect(echo).toBeDefined();
    if (echo !== undefined) {
      expect(echo.fg).toEqual(rgbaOf(light.muted));
      expect(rgbaContrast(echo.fg, echo.bg)).toBeGreaterThanOrEqual(3);
    }

    // Chrome: the header title (bold + `text`) and the footer status (muted).
    const title = spanFor("keryx · agent");
    expect(title).toBeDefined();
    if (title !== undefined) {
      expect(title.fg).toEqual(rgbaOf(light.text));
      expect(rgbaContrast(title.fg, title.bg)).toBeGreaterThanOrEqual(3);
    }
    const status = spanFor("↑1.2K ↓340");
    expect(status).toBeDefined();
    if (status !== undefined) {
      expect(status.fg).toEqual(rgbaOf(light.muted));
      expect(rgbaContrast(status.fg, status.bg)).toBeGreaterThanOrEqual(3);
    }

    chrome.destroy();
    setup.renderer.destroy();
  } finally {
    applyThemeId(previous);
  }
});

otuiTest("/theme switch remaps tone-painted feed text to the new palette's slots (painted frame: known gap)", async () => {
  const otui = requireOtui();
  const previous = getThemeId();
  applyThemeId("groknight", "dark");
  try {
    const dark = getTheme();
    const setup = await otui.testing.createTestRenderer({ width: 100, height: 26 });
    setup.renderer.setBackgroundColor(dark.bg);
    const chrome = await createShellChrome(otui.core, setup.renderer, {
      title: "keryx · agent",
      status: "s/m",
      footerHint: "/ commands",
      placeholder: "ask keryx",
      commands: commandsForMode("agent"),
    });
    const io = createTuiAgentIo(otui.core, setup.renderer, chrome.transcript);
    io.onToolCall?.("read_file", "{}");
    await setup.flush();
    const before = fgOf(setup.captureSpans(), "⚙ read_file");
    expect(before).toEqual(rgbaOf(dark.tool));

    // What `/theme grokday` does: applyThemeId → onThemeChange → chrome.applyTheme
    // → recolorThemeTree, which remaps only values matching an OLD palette slot. A
    // chunk carrying a theme SLOT (what `roleChunk` produces) moves with the
    // palette; the fixed `otui.cyan` hex it replaced could not, which is why the
    // reported cyan survived a switch to a light theme.
    applyThemeId("grokday", "light");
    await setup.flush();
    // The REMAP contract this work guarantees: the chunk is painted from a PALETTE
    // SLOT, so a switch moves it. That is precisely what the fixed `otui.cyan` hex
    // could not do — it matched no slot and so survived every switch.
    const painted = chrome.transcript.getChildren() as unknown as {
      content?: { chunks?: { fg?: { toInts(): number[] } }[] };
    }[];
    expect(painted[0]?.content?.chunks?.[0]?.fg?.toInts()).toEqual(rgbaOf(getTheme().tool));
    // KNOWN GAP, measured rather than assumed: the painted CELLS keep the previous
    // palette until that row repaints for some other reason. Swapping the chunk
    // values, rebuilding the StyledText AND calling requestRender() all left this
    // captured frame at the old colour, so the fix belongs to OpenTUI's
    // invalidation path (recolorThemeTree, shell-chrome.ts) rather than to another
    // guess here. Asserted as it BEHAVES today, so the fix flips one line.
    expect(fgOf(setup.captureSpans(), "⚙ read_file")).toEqual(before);
    chrome.destroy();
    setup.renderer.destroy();
  } finally {
    applyThemeId(previous);
  }
});


otuiTest("interactive recovery renders interrupted output and a fresh answer through real OpenTUI IO", async () => {
  const otui = requireOtui();
  const { renderer, flush, captureCharFrame } = await otui.testing.createTestRenderer({ width: 100, height: 30 });
  try {
    const transcript = new otui.core.BoxRenderable(renderer, { id: "recovery-transcript", flexGrow: 1, flexDirection: "column" });
    renderer.root.add(transcript);
    const io = createTuiAgentIo(otui.core, renderer, transcript);
    const retained: { kind: string; fullText: string }[] = [];
    attachBlockIo(io, (block) => { retained.push(block); return `block${retained.length}`; }, {});
    const provider = scriptedProvider([
      [{ kind: "reasoning_delta", text: "discarded reasoning" }, { kind: "text_delta", text: "Partial output." },
        { kind: "provider_error", error: { kind: "unavailable", retryable: true, message: "offline" } }],
      [{ kind: "reasoning_delta", text: "complete reasoning" }, { kind: "text_delta", text: "Recovered TUI answer." }, { kind: "model_end" }],
    ]);
    const history: NormalizedMessage[] = [];
    const deps: AgentDeps = { provider, providerId: "scripted", modelId: "m", tools: [], systemInstruction: "sys", idSeq: fixedIdSeq(), maxRounds: 1 };
    await runAgentTurn(io, deps, history, "hello", { recovery: { random: () => 0, wait: async () => {
      await flush();
      expect(captureCharFrame()).toContain("[recovering]");
      expect(retained).toHaveLength(0);
    } } });
    await flush();
    const frame = captureCharFrame();
    expect(frame).toContain("[interrupted output]");
    expect(frame).toContain("Recovered TUI answer.");
    expect(retained.filter((block) => block.kind === "thought").map((block) => block.fullText)).toEqual(["complete reasoning"]);
    expect(history.filter((m) => m.role === "user")).toHaveLength(1);
    expect(history.at(-1)?.content).toBe("Recovered TUI answer.");
  } finally { renderer.destroy(); }
});


test("session replacement paths revoke foreground callbacks before replacing the global session", () => {
  const source = readFileSync(join(import.meta.dir, "tui-shell.ts"), "utf8");
  for (const anchor of ["const applyOpened =", "const startNewSession ="]) {
    const start = source.indexOf(anchor);
    const replace = source.indexOf("liveSession = opened.handle;", start);
    expect(start).toBeGreaterThan(-1);
    const body = source.slice(start, replace);
    expect(body).toContain("invalidateForegroundSession();");
  }
  const invalidation = source.slice(source.indexOf("const invalidateForegroundSession ="), source.indexOf("const applyOpened ="));
  expect(invalidation).toContain("foregroundOperation.invalidateSession();");
  // A forced line lives only in the handoff (it is already out of the queue), so
  // a session switch must give it back rather than clear it away.
  expect(invalidation).toContain("forceHandoff.drainPending();");
  expect(invalidation).not.toContain("forceHandoff.clear();");
  expect(invalidation).toContain("turnLoop.replaceQueue([...parked, ...turnLoop.queue]);");
  expect(invalidation).toContain("clearTimeout(sessionPersistTimer)");
  const finalizer = source.slice(source.indexOf("const accepted = settleForegroundOperation(foregroundOperation, operation);"));
  expect(finalizer.indexOf("if (!accepted)")).toBeLessThan(finalizer.indexOf("remoteQueue.turnSettled"));
  expect(finalizer.indexOf("if (!accepted)")).toBeLessThan(finalizer.indexOf("flushSessionCheckpoint()"));
});

otuiTest("busy recipient Escape restores the draft and only explicit recipients deliver it", async () => {
  const otui = requireOtui();
  const setup = await otui.testing.createTestRenderer({ width: 100, height: 30 });
  const { renderer, mockInput, mockMouse, flush, captureCharFrame } = setup;
  const cwd = await mkdtemp(join(tmpdir(), "keryx-busy-route-"));
  const chrome = await createShellChrome(otui.core, renderer, {
    title: "keryx · agent",
    status: "scripted/m",
    footerHint: "/ commands",
    placeholder: "ask keryx",
    commands: commandsForMode("agent"),
  });
  const draft = "  follow-up draft\n  with a second line  ";
  const delivered: string[] = [];
  let recipientSessionChanged = false;
  let pending: Promise<void> | undefined;
  chrome.onSubmit((line, originalDraft) => {
    pending = routeBusyMessage(otui.core, chrome, cwd, line, originalDraft, {
      blockedReason: () => recipientSessionChanged ? "Session changed." : undefined,
      main: () => { delivered.push(`main:${line}`); },
      side: () => { delivered.push(`side:${line}`); },
    });
  });
  const openPicker = async (textWhileOpening = "") => {
    mockInput.pressEnter();
    // These keys reach the composer before the asynchronous journal takes focus.
    await mockInput.pressKeys([...textWhileOpening]);
    // The renderer can be idle while the decision journal is still writing.
    for (let attempt = 0; attempt < 100; attempt++) {
      await flush();
      const frame = captureCharFrame();
      if (frame.includes("Main agent is busy") && frame.includes("Side-1")) return frame;
      await Bun.sleep(20);
    }
    throw new Error("The busy recipient picker did not open");
  };
  try {
    chrome.startBusy();
    chrome.input.value = draft;
    await openPicker();
    expect(chrome.input.value).toBe("");
    await pressEscapeAndSettle(setup);
    await pending;
    expect(delivered).toEqual([]);
    expect(chrome.isBusy()).toBe(true);
    expect(chrome.input.value).toBe(draft);
    expect(chrome.textarea.focused).toBe(true);

    await openPicker("new draft");
    expect(chrome.input.value).toBe("new draft");
    await pressEscapeAndSettle(setup);
    await pending;
    expect(delivered).toEqual([]);
    expect(chrome.input.value).toBe(`${draft}\nnew draft`);
    expect(chrome.textarea.focused).toBe(true);

    for (const [route, label] of [["main", "Main queue"], ["side", "Side-1"]] as const) {
      chrome.input.value = draft;
      const lines = (await openPicker()).split("\n");
      const row = lines.findIndex((line) => line.includes(label));
      expect(row).toBeGreaterThanOrEqual(0);
      await mockMouse.click(lines[row]!.indexOf(label), row);
      await pending;
      expect(delivered).toEqual([`${route}:${draft.trim()}`]);
      expect(chrome.input.value).toBe("");
      delivered.length = 0;
    }

    for (const label of ["Main queue", "Side-1"]) {
      recipientSessionChanged = false;
      chrome.input.value = draft;
      const lines = (await openPicker("new draft")).split("\n");
      const row = lines.findIndex((line) => line.includes(label));
      expect(row).toBeGreaterThanOrEqual(0);
      recipientSessionChanged = true;
      await mockMouse.click(lines[row]!.indexOf(label), row);
      await pending;
      expect(delivered).toEqual([]);
      expect(chrome.input.value).toBe(`${draft}\nnew draft`);
    }
  } finally {
    chrome.destroy();
    renderer.destroy();
    await rm(cwd, { recursive: true, force: true });
  }
});
