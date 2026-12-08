// Drives one claude turn over stream-json stdin/stdout and answers each
// `can_use_tool` control request itself (the SDK host role), after a delay.
// Usage: bun stdio-gate.ts <label> <cwd> <argv-json> <message> [delayMs]
import { writeFileSync, appendFileSync } from "node:fs";
const [label, cwd, argvJson, message, delayArg] = process.argv.slice(2);
const argv: string[] = JSON.parse(argvJson!);
const delay = Number(delayArg ?? 3000);
const out = `${import.meta.dir}/../runs/${label}`;
writeFileSync(`${out}.argv.json`, JSON.stringify(argv, null, 1));
writeFileSync(`${out}.stdout`, "");
writeFileSync(`${out}.stdin`, "");
const proc = Bun.spawn(argv, { cwd: cwd!, stdin: "pipe", stdout: "pipe", stderr: "pipe" });
const write = (o: unknown) => {
  const line = JSON.stringify(o) + "\n";
  appendFileSync(`${out}.stdin`, line);
  proc.stdin.write(line);
  proc.stdin.flush();
};
write({ type: "user", message: { role: "user", content: [{ type: "text", text: message }] } });
const timer = setTimeout(() => proc.kill(), 240_000);
const decoder = new TextDecoder();
let buf = "";
for await (const chunk of proc.stdout) {
  buf += decoder.decode(chunk);
  let nl;
  while ((nl = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, nl);
    buf = buf.slice(nl + 1);
    appendFileSync(`${out}.stdout`, line + "\n");
    let o: any;
    try { o = JSON.parse(line); } catch { continue; }
    if (o.type === "control_request" && o.request?.subtype === "can_use_tool") {
      await new Promise((r) => setTimeout(r, delay));
      const cmd = String(o.request.input?.command ?? "");
      const allow = o.request.tool_name === "Bash" && cmd.startsWith("git ");
      write({
        type: "control_response",
        response: {
          subtype: "success",
          request_id: o.request_id,
          response: allow
            ? { behavior: "allow", updatedInput: o.request.input }
            : { behavior: "deny", message: `denied by stdio gate: ${o.request.tool_name} ${cmd}` },
        },
      });
    }
    if (o.type === "result") proc.stdin.end();
  }
}
const exit = await proc.exited;
clearTimeout(timer);
writeFileSync(`${out}.stderr`, await new Response(proc.stderr).text());
writeFileSync(`${out}.exit.json`, JSON.stringify({ exit }));
console.log(JSON.stringify({ label, exit }));
