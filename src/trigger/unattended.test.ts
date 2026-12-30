import { expect, test } from "bun:test";
import { OPERATOR_COMMANDS } from "../commands/review-operator";
import { HOST_QUESTION_VERBS } from "../review/host-question-verbs";
import { isUnattendedExcludedTool, unattendedRefusal, unattendedShellRefusal } from "./unattended";

test("flow completion exceptions are never offered or confirmed unattended", () => {
  expect(isUnattendedExcludedTool("flow_complete_exceptions")).toBe(true);
  expect(unattendedRefusal("flow_complete_exceptions", {})).toContain("not offered");
  expect(unattendedShellRefusal('keryx flow complete 469 --accept-gate review:head-commit --reason known'))
    .toContain("only an operator");
  expect(unattendedShellRefusal('keryx flow base set 469 --base main --reason retargeted'))
    .toContain("only an operator");
  expect(unattendedShellRefusal("keryx flow check-complete 469 --json")).toBeUndefined();
});

test("R2-40: an unattended run cannot state the coverage waiver or the over-ceiling answer, in any spelling", () => {
  for (const command of [
    'keryx review complete p --waive-coverage "operator said skip"',
    'keryx review complete p --waive-""coverage "x y z"',
    "keryx review complete p $'--waive\\x2dcoverage' x",
    'keryx review chunks estimate --package p --answer yes --quote "operator said go"',
    'keryx review chunks estimate --package p --ans""wer yes --quote x',
  ]) {
    expect(unattendedShellRefusal(command)).toContain("operator's own statement");
  }
});

test("R2-40: the routine chunk verbs stay open to an unattended run", () => {
  expect(unattendedShellRefusal("keryx review chunks next --package p")).toBeUndefined();
  expect(unattendedShellRefusal("keryx review coverage --package p")).toBeUndefined();
});

test("flow 467: the floor refuses a keryx review invocation that carries --answered-by, in every spelling it can see", () => {
  for (const command of [
    "keryx review waive-mutation --package P --answered-by claude-code:q",
    "keryx review waive-mutation --package P --answered\\\n-by claude-code:q",
    "keryx review $'waive-mutation' --package P --answered-by claude-code:q",
    "keryx review waive-mutation --package P --answered-by=claude-code:q",
    'keryx review decide-premise --package P --answered"-by" x',
    "bunx keryx --json review confirm-plan --package P --answered-by x",
    "bun src/cli.ts review override-reviewers --answered-by=x",
    "sh -c 'keryx review waive-mutation --package P --answered-by x'",
    "echo ok && /usr/local/bin/keryx review waive-mutation --answered-by x",
    "printf 'keryx review waive-mutation --answered-by x' | sh",
    // U05: eval is a shell wrapper; U04: wrappers nest.
    "eval 'keryx review waive-mutation --package P --answered-by x'",
    `sh -c "sh -c 'keryx review waive-mutation --package P --answered-by x'"`,
  ]) {
    expect(unattendedShellRefusal(command), command).toContain("--answered-by");
  }
});

test("flow 467: a mention of a verb and the flag that is not one keryx invocation is not the floor's business", () => {
  for (const command of [
    "echo 'review waive-mutation' | grep -e --answered-by",
    "rg --answered-by src && keryx review waive-mutation --package P",
    "keryx review waive-mutation --package P; echo --answered-by",
    "grep -n answered-by src/commands/review-operator.ts",
    "echo keryx review waive-mutation --answered-by x",
    // U03: quoted text that only reaches a printing command is a mention unless it is piped into a shell.
    "echo 'keryx review waive-mutation --answered-by x'",
    "printf 'keryx review waive-mutation --answered-by x'",
    "echo 'keryx review waive-mutation --answered-by x' | tee out.txt",
    // U09: cat only prints.
    "cat keryx review waive-mutation --answered-by x",
    "keryx review estimate --package p --answered-by x",
    "keryx review confirm-plan --package p",
  ]) {
    expect(unattendedShellRefusal(command), command).toBeUndefined();
  }
  // Not detectable: a flag held in a variable (`keryx review waive-mutation $FLAG`); the run's environment refuses it.
});

test("flow 467: the floor's verb list is the operator commands that record a decision", () => {
  expect([...HOST_QUESTION_VERBS, "verify-run"].sort()).toEqual([...OPERATOR_COMMANDS].sort());
});

test("a quoted or escaped spelling of a forbidden flow command is refused like the plain one", () => {
  for (const command of [
    'keryx flow task "lane" 001 T2 --branch b',
    "keryx flow task 'plan' 001 T2",
    "keryx flow de\\livery set 001 task-prs --reason r",
    `"keryx" 'flow' "task" 'lane' 001 T2`,
    "keryx flow br''anch set 001 --branch b --reason r",
    "keryx flow \\\n complete 001",
    `sh -c 'keryx "flow" complete 001'`,
    'keryx "flow" close 001',
    'npm "publish"',
  ]) {
    expect(unattendedShellRefusal(command), command).toBeDefined();
  }
});

test("an unattended run cannot choose task pull requests at flow init", () => {
  for (const command of [
    "keryx flow init --title x --delivery task-prs",
    "keryx flow init --title x --delivery=task-prs",
    'keryx flow init --delivery "task-prs" --title x',
    "keryx flow init --title x '--delivery' task-prs",
    'keryx flow init --title x --delivery "$MODE"',
    "keryx flow init --title x --delivery",
    "keryx flow init --title x --delivery single-pr --delivery task-prs",
  ]) {
    expect(unattendedShellRefusal(command), command).toContain("--delivery");
  }
  for (const command of [
    "keryx flow init --title x",
    "keryx flow init --title x --delivery single-pr",
    "keryx flow init --title x --delivery=single-pr && keryx flow list",
  ]) {
    expect(unattendedShellRefusal(command), command).toBeUndefined();
  }
});

/** Every way the shell lets a word be written, with a forbidden command (`true`) and an ordinary one (`false`). */
test.each([
  // A line break inside a quoted word does not hide what follows it.
  ['keryx flow init --title "a\nb" --delivery task-prs', true],
  ["keryx flow init --title 'a\nb' --delivery=task-prs", true],
  ["keryx flow init --title $'a\nb' --delivery task-prs", true],
  ["keryx flow init --title $'it\\'s; one' --delivery task-prs", true],
  ['keryx flow init --title "a\nb" "--delivery" \'task-prs\'', true],
  ["keryx flow init --delivery \\\ntask-prs", true],
  ["keryx fl\\\now complete 001", true],
  ['keryx "fl\\\now" complete 001', true],
  ["keryx $'flow' $'\\x63omplete' 001", true],
  ['keryx $"flow" complete 001', true],
  // Redirections between the words.
  ["keryx flow 2>/dev/null close 001", true],
  ["keryx flow >x task lane 001 T2", true],
  ["keryx >>log 2>&1 flow complete 001", true],
  ["keryx flow &>x init --delivery task-prs", true],
  ["keryx flow <in init --delivery task-prs", true],
  // Scripts, substitutions, heredocs and pipes.
  ["bash -c 'keryx \"flow\" complete 001'", true],
  ['sh -c "keryx flow init --title \\"a\nb\\" --delivery task-prs"', true],
  ["eval keryx '\"flow\"' complete 001", true],
  ['echo "$(keryx \'flow\' complete 001)"', true],
  ["echo 'keryx \"flow\" complete 001' | sh", true],
  ["sh <<EOF\nkeryx \"flow\" complete 001\nEOF", true],
  ["cat <<EOF\nit's text\nEOF\nkeryx \"flow\" complete 001", true],
  ["# it's a note\nkeryx 'flow' complete 001", true],
  ['echo x > fl""ow.json', true],
  // Ordinary commands, all allowed by 1.0.0.
  ['grep -n "flow" start.sh', false],
  ["grep -rn 'flow \"close\"' src", false],
  ["grep -rn \"flow 'start'\" docs", false],
  ["git grep 'flow \"complete\"' src", false],
  ['keryx flow init --title "explain --delivery flag"', false],
  ['keryx flow init --title "two\nlines" --delivery single-pr', false],
  ["keryx flow init --title x >out.txt 2>&1", false],
  ["keryx flow status 001 2>/dev/null", false],
  ['git commit -m "fix: flow \\"close\\" wording"', false],
  ['git commit -m "first line\nit\'s the second"', false],
  ["bun test src/flow/lane.test.ts", false],
] as const)("the shell's reading of %j is refused: %p", (command, refused) => {
  expect(unattendedShellRefusal(command) !== undefined).toBe(refused);
});

test("an unattended run cannot change a schedule from its shell, whichever verb it uses", () => {
  for (const verb of ["add", "edit", "remove", "pause", "resume", "run"]) {
    expect(unattendedRefusal("shell_exec", { command: `keryx schedule ${verb} nightly` })).toBeDefined();
  }
  expect(unattendedRefusal("shell_exec", { command: "keryx schedule list" })).toBeUndefined();
});
