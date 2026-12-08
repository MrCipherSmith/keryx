// Minimal client for `codex app-server` (stdio JSON-RPC). Records every line both ways.
// Usage: bun codex-app.ts <label> <spawnCwd> <threadCwd> <mode:new|resume> <threadIdOrDash> <outputSchemaFileOrDash> <message> [<message> ...]
// Each message is one turn/start on the same thread. Approvals: a command starting with
// "git " is accepted, anything else declined; a file change is accepted. Each answer waits 3 s.
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
const [label, spawnCwd, threadCwd, mode, threadArg, schemaArg, ...messages] = process.argv.slice(2);
const out = `${import.meta.dir}/../runs/${label}`;
writeFileSync(`${out}.wire.jsonl`, "");
const argv = ["codex", "app-server", "--listen", "stdio://"];
writeFileSync(`${out}.argv.json`, JSON.stringify(argv));
const proc = Bun.spawn(argv, { cwd: spawnCwd!, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
let nextId = 1;
const pending = new Map<number, (v: any) => void>();
const rec = (dir: string, o: unknown) => appendFileSync(`${out}.wire.jsonl`, JSON.stringify({ dir, msg: o }) + "\n");
const send = (o: any) => { rec("out", o); proc.stdin.write(JSON.stringify(o) + "\n"); proc.stdin.flush(); };
const call = (method: string, params: unknown) => new Promise<any>((res) => { const id = nextId++; pending.set(id, res); send({ jsonrpc: "2.0", id, method, params }); });
let turnDone: ((v: any) => void) | undefined;
(async () => {
  const dec = new TextDecoder(); let buf = "";
  for await (const chunk of proc.stdout) {
    buf += dec.decode(chunk); let nl;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl); buf = buf.slice(nl + 1);
      let o: any; try { o = JSON.parse(line); } catch { rec("in-raw", line); continue; }
      rec("in", o);
      if (o.id !== undefined && o.method === undefined) { pending.get(o.id)?.(o); pending.delete(o.id); continue; }
      if (o.method === "turn/completed") turnDone?.(o);
      if (o.id !== undefined && o.method) {
        await new Promise((r) => setTimeout(r, 3000));
        let result: any = {};
        if (o.method === "item/commandExecution/requestApproval") {
          const cmd = String(o.params?.command ?? "");
          result = { decision: /(^|[\s"'])(git\s|printf\s)/.test(cmd) ? "accept" : "decline" };
        } else if (o.method === "item/fileChange/requestApproval") result = { decision: "accept" };
        else if (o.method === "item/permissions/requestApproval") result = { permissions: {}, scope: "turn" };
        send({ jsonrpc: "2.0", id: o.id, result });
      }
    }
  }
})();
const stderrP = new Response(proc.stderr).text();
const init = await call("initialize", { clientInfo: { name: "keryx-probe", version: "0.0.1" }, capabilities: {} });
send({ jsonrpc: "2.0", method: "initialized" });
const threadParams = { cwd: threadCwd, approvalPolicy: "untrusted", sandbox: "workspace-write" };
const started = mode === "resume"
  ? await call("thread/resume", { threadId: threadArg, ...threadParams })
  : await call("thread/start", threadParams);
const threadId = started.result?.thread?.id ?? threadArg;
const summary: any[] = [{ init: init.result ? "ok" : init.error, thread: started.error ?? threadId }];
for (const text of messages) {
  const done = new Promise<any>((r) => (turnDone = r));
  const params: any = { threadId, input: [{ type: "text", text }] };
  if (schemaArg && schemaArg !== "-") params.outputSchema = JSON.parse(readFileSync(schemaArg, "utf8"));
  const res = await call("turn/start", params);
  if (res.error) { summary.push({ turnStartError: res.error }); break; }
  const t = await Promise.race([done, new Promise((r) => setTimeout(() => r({ timeout: true }), 300_000))]);
  summary.push({ turn: (t as any).params?.turn?.status ?? t });
}
proc.stdin.end(); proc.kill();
writeFileSync(`${out}.stderr`, await stderrP);
writeFileSync(`${out}.summary.json`, JSON.stringify({ threadId, summary }, null, 1));
console.log(JSON.stringify({ threadId, summary }));
process.exit(0);
