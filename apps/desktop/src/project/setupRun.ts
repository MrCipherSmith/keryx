// The Run menu's Setup entries: the required steps of one setup scenario from src/commands/setup-scenarios.ts
// (the list `keryx setup` prints), run in order by one POSIX sh script in one terminal tab. No React, no Tauri.
//
// The process is `/bin/sh -c <script> keryx-setup <keryx path>`: the window's keryx reaches the script only as
// `$1`, and every literal the script holds is single-quoted, so no step, path or title is read as shell syntax.

import type { SetupScenario, SetupStep } from "../../../../src/commands/setup-scenarios";

/** One required step as the script runs it. */
export interface SetupRunStep {
  /** The keryx arguments, without the leading `keryx`. */
  args: readonly string[];
  /** The command as shown, e.g. `keryx standard doctor`. */
  line: string;
  /** A read whose non-zero exit reports findings: the run goes on past it. */
  diagnostic: boolean;
}

// A word the script may pass on: the plain words commandLine shows unquoted. A placeholder (`<editor>`), a quote,
// an operator (`;`, `&`, `|`, `>`), an expansion (`$`, a backtick) or parentheses never match.
const PLAIN_WORD = /^[A-Za-z0-9._:/@+=-]+$/;

function runStep(step: Pick<SetupStep, "cli" | "diagnostic">): SetupRunStep {
  const { cli } = step;
  if (!cli.startsWith("keryx ")) throw new Error(`setup step "${cli}" is not a keryx command, so the Run menu does not run it`);
  const args = cli.split(" ").slice(1);
  if (!args.every((word) => PLAIN_WORD.test(word))) {
    throw new Error(`setup step "${cli}" has a word that is not a plain argument (a placeholder, a quote or shell syntax), so the Run menu does not run it`);
  }
  return { args, line: cli, diagnostic: step.diagnostic === true };
}

/** The scenario's required steps, in order. Throws for a required step that is not one plain keryx command. */
export function setupRunSteps(scenario: Pick<SetupScenario, "steps">): SetupRunStep[] {
  return scenario.steps.filter((step) => step.required).map(runStep);
}

/** `it's` becomes `'it'\''s'`: one shell word, read literally. */
const quote = (word: string) => `'${word.replace(/'/g, `'\\''`)}'`;

/** The terminal tab title: `Setup · Refresh`. */
export function setupTitle(scenario: Pick<SetupScenario, "tab">): string {
  return `Setup · ${scenario.tab}`;
}

/**
 * A POSIX sh script that runs the scenario's required steps with the keryx program given as `$1`. It prints a
 * `▶ [i/n] keryx …` header before each step. A failing step stops the run with that step's exit code, except a
 * diagnostic that exits 1..125, whose findings are counted and the run goes on. Exit 126 or 127 on a diagnostic
 * (command not executable / not found) still stops the run. Init refuses to run over an existing
 * `.metaproject/index.md`, because it rewrites the scaffold.
 */
export function setupScript(scenario: SetupScenario): string {
  const steps = setupRunSteps(scenario);
  const lines = [
    `k=\${1:?keryx-setup needs the keryx program as its first argument}`,
    `tab=${quote(scenario.tab)}`,
    `n=${steps.length}`,
    "found=0",
  ];
  if (scenario.id === "init") {
    lines.push(
      "if [ -e .metaproject/index.md ]; then",
      `  echo ${quote("This project already has .metaproject/index.md. Init rewrites the scaffold: use Refresh or Repair instead.")} >&2`,
      "  exit 2",
      "fi",
    );
  }
  lines.push(
    "# run <i> <line> <diagnostic 1|0> <keryx args...>",
    "run() {",
    "  i=$1; line=$2; diagnostic=$3; shift 3",
    `  if [ "$i" -gt 1 ]; then echo; fi`,
    `  printf '▶ [%s/%s] %s\\n' "$i" "$n" "$line"`,
    `  "$k" "$@"`,
    "  code=$?",
    `  if [ "$code" -eq 0 ]; then return 0; fi`,
    `  if [ "$diagnostic" = 1 ] && [ "$code" -lt 126 ]; then`,
    "    found=$((found + 1))",
    `    printf '%s: exit %s (diagnostic, continuing)\\n' "$line" "$code"`,
    "    return 0",
    "  fi",
    `  printf '\\n✗ %s stopped at step %s/%s: %s (exit %s)\\n' "$tab" "$i" "$n" "$line" "$code"`,
    `  exit "$code"`,
    "}",
    ...steps.map((s, i) => ["run", String(i + 1), quote(s.line), s.diagnostic ? "1" : "0", ...s.args.map(quote)].join(" ")),
    `if [ "$found" -gt 0 ]; then`,
    `  printf '\\n✓ %s: %s steps done (%s diagnostics reported findings)\\n' "$tab" "$n" "$found"`,
    "else",
    `  printf '\\n✓ %s: %s steps done\\n' "$tab" "$n"`,
    "fi",
  );
  return `${lines.join("\n")}\n`;
}

/** The terminal process for a Setup entry. Throws, like setupRunSteps, for a scenario with a refused step. */
export function setupRunArgv(scenario: SetupScenario, keryxPath: string): string[] {
  return ["/bin/sh", "-c", setupScript(scenario), "keryx-setup", keryxPath];
}
