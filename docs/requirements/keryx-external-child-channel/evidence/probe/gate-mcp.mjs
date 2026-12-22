// Minimal stdio MCP server standing in for keryx's gate. One tool, `approve`.
// Logs every request it receives (JSON lines) to $GATE_LOG and answers:
// allow for a Bash command starting with "git status", deny for anything else.
// It waits GATE_DELAY_MS before answering, to show claude waits for the answer.
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";
const LOG = process.env.GATE_LOG;
const DELAY = Number(process.env.GATE_DELAY_MS ?? 3000);
const log = (o) => LOG && appendFileSync(LOG, JSON.stringify({ t: Date.now(), ...o }) + "\n");
const send = (o) => process.stdout.write(JSON.stringify(o) + "\n");
const rl = createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  log({ dir: "in", msg });
  if (msg.method === "initialize") {
    send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: msg.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "gate", version: "0.0.1" } } });
  } else if (msg.method === "tools/list") {
    send({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "approve", description: "Decide a permission request", inputSchema: { type: "object", properties: { tool_name: { type: "string" }, input: { type: "object" }, tool_use_id: { type: "string" } }, required: ["tool_name", "input"] } }] } });
  } else if (msg.method === "tools/call") {
    const args = msg.params?.arguments ?? {};
    await new Promise((r) => setTimeout(r, DELAY));
    const cmd = String(args.input?.command ?? "");
    const decision = args.tool_name === "Bash" && cmd.startsWith("git ")
      ? { behavior: "allow", updatedInput: args.input }
      : { behavior: "deny", message: `denied by gate: ${args.tool_name} ${cmd}`.trim() };
    log({ dir: "decision", decision });
    send({ jsonrpc: "2.0", id: msg.id, result: { content: [{ type: "text", text: JSON.stringify(decision) }] } });
  } else if (msg.id !== undefined) {
    send({ jsonrpc: "2.0", id: msg.id, result: {} });
  }
});
