// Prints the argv keryx's codecs build, as JSON.
// Usage: bun argv.ts <claude|codex|agy> <launch|resume> <json-input> [sessionRef] [message]
const WT = "<home>/work/sandbox/keryx/.claude/worktrees/child-channel-cli-evidence-81b1b7";
const { buildClaudeArgv, buildClaudeResumeArgv } = await import(`${WT}/src/harness/external/codec/claude-cli.ts`);
const { buildCodexArgv, buildCodexResumeArgv } = await import(`${WT}/src/harness/external/codec/codex-cli.ts`);
const { buildAntigravityArgv, buildAntigravityResumeArgv } = await import(`${WT}/src/harness/external/codec/antigravity-cli.ts`);
const [agent, kind, inputJson, ref, msg] = process.argv.slice(2);
const input = JSON.parse(inputJson!);
let argv: readonly string[];
const { buildClaudeStreamingArgv } = await import(`${WT}/src/harness/external/codec/claude-cli.ts`);
if (agent === "claude" && kind === "stream") argv = buildClaudeStreamingArgv(input);
else if (agent === "claude") argv = kind === "launch" ? buildClaudeArgv(input) : buildClaudeResumeArgv(ref!, msg!, input);
else if (agent === "codex") argv = kind === "launch" ? buildCodexArgv(input) : buildCodexResumeArgv(ref!, msg!, input);
else argv = kind === "launch" ? buildAntigravityArgv(input) : buildAntigravityResumeArgv(ref!, msg!, input);
console.log(JSON.stringify(argv));
