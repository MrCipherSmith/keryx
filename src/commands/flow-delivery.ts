/** Flow 571: `flow delivery set`, `flow branch set`, `flow init --delivery` and their `flow status` lines. */
import { optionValue } from "../lib/args";
import { style, symbols } from "../lib/ui";
import { FLOW_DELIVERY_MODES, readDelivery } from "../flow/service";
import type { FlowService, FlowState } from "../flow/types";

const DELIVERY_USAGE = `Usage: keryx flow delivery set <id> ${FLOW_DELIVERY_MODES.join("|")} --reason "<why>"`;
const BRANCH_USAGE = 'Usage: keryx flow branch set <id> --branch <branch> --reason "<why>"';

export const FLOW_DELIVERY_HELP: readonly string[] = [
  'keryx flow delivery set <id> single-pr|task-prs --reason "<why>"   (how code tasks land; `flow init --delivery task-prs` sets it at creation; refused once a task has an attempt or a lane, or a code task is done)',
  'keryx flow branch set <id> --branch <branch> --reason "<why>"   (record or repair the flow branch of a task-prs flow; never the base or the default branch)',
];

/**
 * The raw `--delivery` value, or `undefined` when absent. Given with no value it
 * is passed on as "" so the service refuses it instead of taking the default.
 */
export function deliveryFlag(args: string[]): string | undefined {
  const given = args.filter((arg) => arg === "--delivery" || arg.startsWith("--delivery=")).length;
  if (given > 1) {
    throw new Error("--delivery was given more than once; pass it once.");
  }
  return given === 1 ? (optionValue(args, "--delivery") ?? "") : undefined;
}

/**
 * `set <positionals…> --flag <value>…`, with exactly `count` positionals and no
 * flag but the named ones: anything else is a usage error, not silently dropped.
 */
function parseSet(
  args: string[],
  count: number,
  flags: readonly string[],
  usage: string,
): { positionals: string[]; values: Map<string, string> } {
  if (args[0] !== "set") throw new Error(usage);
  const positionals: string[] = [];
  const values = new Map<string, string>();
  for (let index = 1; index < args.length; index += 1) {
    const token = args[index] as string;
    if (!token.startsWith("--")) {
      positionals.push(token);
      continue;
    }
    const equals = token.indexOf("=");
    const name = equals > 0 ? token.slice(0, equals) : token;
    let value = equals > 0 ? token.slice(equals + 1) : args[index + 1];
    if (equals <= 0) index += 1;
    if (value !== undefined && flags.includes(value)) value = undefined;
    if (!flags.includes(name) || value === undefined || values.has(name)) throw new Error(usage);
    values.set(name, value);
  }
  if (positionals.length !== count || values.size !== flags.length) throw new Error(usage);
  return { positionals, values };
}

export async function runDelivery(service: FlowService, args: string[]): Promise<void> {
  const { positionals, values } = parseSet(args, 2, ["--reason"], DELIVERY_USAGE);
  const flow = await service.deliverySet({
    cwd: process.cwd(),
    id: positionals[0] as string,
    delivery: positionals[1] as string,
    reason: values.get("--reason") as string,
  });
  const mode = readDelivery(flow);
  console.log(`  ${style.green(symbols.ok)} Flow ${flow.id} delivery: ${mode}`);
  // Switched after `flow start`, which is what records the branch: say how to record it.
  if (mode === "task-prs" && flow.branch === undefined && flow.status !== "initializing" && flow.status !== "ready") {
    console.log(`  ${style.dim(symbols.bullet)} The flow branch is not recorded: keryx flow branch set ${flow.id} --branch <branch> --reason "<why>"`);
  }
}

export async function runBranch(service: FlowService, args: string[]): Promise<void> {
  const { positionals, values } = parseSet(args, 1, ["--branch", "--reason"], BRANCH_USAGE);
  const flow = await service.branchSet({
    cwd: process.cwd(),
    id: positionals[0] as string,
    branch: values.get("--branch") as string,
    reason: values.get("--reason") as string,
  });
  console.log(`  ${style.green(symbols.ok)} Flow ${flow.id} branch: ${flow.branch}`);
}

/** The `flow status` rows: the mode always, the flow branch only where the mode has one. */
export function deliveryLines(flow: Pick<FlowState, "delivery" | "branch">): string[] {
  const mode = readDelivery(flow);
  return [
    `  delivery: ${mode}`,
    ...(mode === "task-prs" ? [`  branch:  ${flow.branch ?? style.dim("not recorded")}`] : []),
  ];
}
