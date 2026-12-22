// Metaproject setup guide (read-only).
//
// What `keryx setup` prints and the shell's `/setup` modal shows. It renders the
// three scenarios an operator needs (from scratch, after a pull, and when
// something is stale), marks every step required or optional with its reason,
// and ends with the prompt that asks a coding agent to run that scenario. The
// prompt is built from the steps, so it cannot drift from the list.
//
// This module only prints, and `keryx setup` runs nothing. The steps are run
// elsewhere: after an explicit confirmation, the modal's Run has keryx run them
// itself, one background job per step (src/tui/setup-run.ts), and the Desktop
// Run menu runs a scenario's required steps in a terminal tab
// (apps/desktop/src/project/setupRun.ts). Wiki prose enrichment is a later swarm
// step and is not claimed to exist here.

import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import {
  buildSetupAgentPrompt,
  SETUP_SCENARIO_IDS,
  SETUP_SCENARIOS,
  setupScenario,
  type SetupScenario,
  type SetupScenarioId,
  type SetupStep,
} from "./setup-scenarios";

// The scenarios live in setup-scenarios.ts, which has no Node imports so the Desktop web view
// can read the same list. Re-exported here so every importer of this module keeps working.
export { buildSetupAgentPrompt, SETUP_SCENARIO_IDS, SETUP_SCENARIOS, setupScenario } from "./setup-scenarios";
export type { SetupPromptOptions, SetupScenario, SetupScenarioId, SetupStep } from "./setup-scenarios";

function hasEntries(dir: string): boolean {
  try {
    return readdirSync(dir).length > 0;
  } catch {
    return false;
  }
}

/**
 * Which scenario fits `root`: no `.metaproject/index.md` is init; the index with a
 * manifest and a module directory is refresh; any other combination is repair.
 * Reads the file system only, synchronously, so the modal can pick its tab on open.
 */
export function detectSetupScenario(root: string): SetupScenarioId {
  const base = path.join(root, ".metaproject");
  if (!existsSync(path.join(base, "index.md"))) return "init";
  const complete = existsSync(path.join(base, "metaproject.json")) && hasEntries(path.join(base, "modules"));
  return complete ? "refresh" : "repair";
}

export type SetupRequest =
  | { readonly kind: "all" }
  | { readonly kind: "scenario"; readonly scenario: SetupScenario }
  | { readonly kind: "error"; readonly message: string };

/**
 * One reading of `setup [init|refresh|repair]` for the CLI and every shell
 * surface, so an unknown or extra argument is an error everywhere rather than
 * a silent fallback to the full guide in the shell.
 */
export function parseSetupArgs(args: readonly string[]): SetupRequest {
  const words = args.flatMap((arg) => arg.split(/\s+/)).filter(Boolean);
  if (words.length === 0) return { kind: "all" };
  const choices = `Choose one of: ${SETUP_SCENARIO_IDS.join(", ")}`;
  if (words.length > 1) {
    return { kind: "error", message: `setup takes one scenario, got: ${words.join(" ")}\n${choices}` };
  }
  const scenario = setupScenario(words[0]!);
  if (scenario === undefined) {
    return { kind: "error", message: `Unknown setup scenario: ${words[0]}\n${choices}` };
  }
  return { kind: "scenario", scenario };
}

/** Readline and agent-REPL text for `/setup [id]`. */
export function renderSetupSlash(argument: string): string {
  const request = parseSetupArgs([argument]);
  if (request.kind === "error") return `${request.message}\n`;
  return `${request.kind === "all" ? renderSetupGuide() : renderSetupScenario(request.scenario)}\n`;
}

function rule(width: number): string {
  return "─".repeat(Math.max(8, width));
}

/** Greedy word wrap. A word longer than the budget stays whole; the budget never drops under 16. */
export function wrapSetupText(text: string, width: number): string[] {
  const budget = Math.max(16, width);
  const out: string[] = [];
  let cur = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (cur.length > 0 && cur.length + 1 + word.length > budget) {
      out.push(cur);
      cur = word;
    } else {
      cur = cur.length > 0 ? `${cur} ${word}` : word;
    }
  }
  if (cur.length > 0) out.push(cur);
  return out.length > 0 ? out : [""];
}

/** The mark printed after a step title, in the CLI and the modal alike. */
export function setupStepMark(step: Pick<SetupStep, "required">): "[required]" | "[optional]" {
  return step.required ? "[required]" : "[optional]";
}

export interface SetupRenderOptions {
  /** Project named in the printed prompt. Default: the current directory. */
  readonly projectRoot?: string;
}

/**
 * One scenario, plain text. `width` wraps prose; a CLI line is never split. Every step carries
 * its required or optional mark and its reason, and the generated prompt (optional steps
 * included) closes the guide.
 */
export function renderSetupScenario(
  scenario: SetupScenario,
  width: number = 78,
  options: SetupRenderOptions = {},
): string {
  const lines: string[] = [
    scenario.title,
    rule(Math.min(width, scenario.title.length + 8)),
    ...wrapSetupText(scenario.when, width),
    "",
  ];
  scenario.steps.forEach((step, index) => {
    lines.push(`${index + 1}. ${step.title} ${setupStepMark(step)}`);
    lines.push(`   $ ${step.cli}`);
    for (const reason of wrapSetupText(step.why, width - 5)) {
      lines.push(`     ${reason}`);
    }
    for (const note of wrapSetupText(step.note, width - 5)) {
      lines.push(`     ${note}`);
    }
    lines.push("");
  });
  const prompt = buildSetupAgentPrompt(scenario, {
    projectRoot: options.projectRoot ?? process.cwd(),
    includeOptional: true,
  });
  lines.push("Ask the agent:", rule(14));
  for (const promptLine of prompt.split("\n")) {
    for (const line of wrapSetupText(promptLine, width - 2)) {
      lines.push(line.length > 0 ? `  ${line}` : "");
    }
  }
  lines.push("", "This guide only prints the steps. It does not run them.");
  return lines.join("\n");
}

/** All three scenarios, in init, refresh, repair order. */
export function renderSetupGuide(width: number = 78, options: SetupRenderOptions = {}): string {
  const head = ["keryx setup", "Prepare a Metaproject. Pick one scenario; nothing here runs by itself.", ""];
  return [...head, ...SETUP_SCENARIOS.map((scenario) => renderSetupScenario(scenario, width, options))].join("\n\n");
}

export function renderSetupUsage(): string {
  return [
    "keryx setup [init|refresh|repair]",
    "",
    "Print the Metaproject preparation guide. Does not run init, update, or sync.",
    "",
    "  init      From scratch: scaffold, graph, gates; wiki, memory and hooks as optional steps.",
    "  refresh   After a pull: update service files and rebuild stale layers.",
    "  repair    Partial or stale: diagnose first, then idempotent rebuild.",
    "",
    "Each step is marked [required] or [optional] with its reason, and the guide ends with the",
    "prompt that asks a coding agent to run the scenario in this directory.",
    "",
    "No argument prints all three. In keryx shell, /setup opens the same guide on the tab that",
    "fits the project; there c copies the prompt, o shows the optional steps, and r runs the",
    "prompt through an external agent after you confirm it.",
    "",
  ].join("\n");
}
