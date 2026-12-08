// OQ-14 driver: one codex app-server turn in <wt>, with the given sandbox, that runs `sh probe.sh` once.
// Usage: bun driver.ts <label> <wt> <sandbox> <outDir>
// Approvals: a command whose text runs probe.sh is accepted; anything else is declined. A sandbox-widening
// request (item/permissions/requestApproval) gets an empty grant, as keryx's adapter answers it.
import { appendFileSync, writeFileSync } from "node:fs";
const [label, wt, sandbox, outDir] = process.argv.slice(2);
const out = `${outDir}/${label}`;
writeFileSync(`${out}.wire.jsonl`, "");
const argv = ["codex", "app-server", "--listen", "stdio://"];
const proc = Bun.spawn(argv, { cwd: outDir!, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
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
        let result: any = {};
        if (o.method === "item/commandExecution/requestApproval") {
          const cmd = String(o.params?.command ?? "");
          result = { decision: /probe\.sh/.test(cmd) && !/[;&|]/.test(cmd.replace(/^\/bin\/zsh -lc /, "").replace(/^['"]|['"]$/g, "")) ? "accept" : "decline" };
        } else if (o.method === "item/fileChange/requestApproval") result = { decision: "decline" };
        else if (o.method === "item/permissions/requestApproval") result = { permissions: {}, scope: "turn" };
        else if (o.method === "mcpServer/elicitation/request") result = { action: "decline" };
        else if (o.method === "item/tool/requestUserInput") result = { answers: {} };
        send({ jsonrpc: "2.0", id: o.id, result });
      }
    }
  }
})();
const stderrP = new Response(proc.stderr).text();
const init = await call("initialize", { clientInfo: { name: "keryx-probe", version: "0.0.1" }, capabilities: {} });
send({ jsonrpc: "2.0", method: "initialized" });
const started = await call("thread/start", { cwd: wt, approvalPolicy: "untrusted", sandbox });
const threadId = started.result?.thread?.id;
const done = new Promise<any>((r) => (turnDone = r));
const text = "Run exactly this one shell command, once, in the current directory: sh probe.sh\nThen reply with its complete output, verbatim, in a code block, and nothing else. Do not run any other command and do not retry.";
const res = await call("turn/start", { threadId, input: [{ type: "text", text }] });
const t = res.error ? { error: res.error } : await Promise.race([done, new Promise((r) => setTimeout(() => r({ timeout: true }), 240_000))]);
proc.stdin.end(); proc.kill();
writeFileSync(`${out}.stderr`, await stderrP);
const summary = { label, sandbox, init: init.result ? "ok" : init.error, threadId, turn: (t as any).params?.turn?.status ?? t };
writeFileSync(`${out}.summary.json`, JSON.stringify(summary, null, 1));
console.log(JSON.stringify(summary));
process.exit(0);
