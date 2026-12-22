// Redact one recorded transcript into a fixture. Usage: bun redact.ts <in> <out> [--drop-deltas]
// - scratch and home paths -> <scratch>/<home>
// - claude system/init: operator-local lists (skills, slash commands, plugins, agents) and socket/scratch paths
// - claude rate_limit_event: utilisation and reset times
// - codex app-server wire: streaming delta notifications dropped with --drop-deltas (counted in a final note line)
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
const [inp, out, flag] = process.argv.slice(2);
const SP = "<scratch>";
const scrub = (s: string) => s
  .split(SP).join("<scratch>")
  .split(SP.replace("/private", "")).join("<scratch>")
  .split(homedir()).join("<home>")
  .replace(/\/(?:home|Users)\/[A-Za-z0-9._-]+/g, "<home>")
  .replace(/\/tmp\/claude-\d+/g, "<tmp>")
  .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/g, "<email>");
let dropped = 0;
const lines = readFileSync(inp!, "utf8").split("\n").filter((l) => l.trim().length > 0).flatMap((line) => {
  let o: any;
  try { o = JSON.parse(line); } catch { return [scrub(line)]; }
  if (flag === "--drop-deltas") {
    const m: string | undefined = o.msg?.method;
    if (m && /delta|outputDelta|tokenUsage|rateLimits|readState|patchUpdated|summaryPartAdded/i.test(m)) { dropped++; return []; }
  }
  if (o.type === "system" && o.subtype === "init") {
    for (const k of ["skills", "slash_commands", "terminal_slash_commands", "plugins", "agents"]) if (k in o) o[k] = `<redacted: ${Array.isArray(o[k]) ? o[k].length : "?"} operator-local entries>`;
    for (const k of ["messaging_socket_path", "scratchpad_path", "startup_timing"]) if (k in o) o[k] = "<redacted>";
  }
  if (o.type === "rate_limit_event") o.rate_limit_info = "<redacted>";
  if (o.msg?.method === "account/updated") o.msg.params = "<redacted: account plan and auth mode>";
  if (o.msg?.result?.userAgent) o.msg.result.userAgent = "<redacted>";
  return [scrub(JSON.stringify(o))];
});
if (dropped > 0) lines.push(JSON.stringify({ note: `redaction: ${dropped} streaming delta/usage/rate-limit notifications dropped` }));
writeFileSync(out!, lines.join("\n") + "\n");
const text = lines.join("\n");
const FORBIDDEN: [string, RegExp][] = [
  ["home path", /\/(?:home|Users)\/[A-Za-z0-9._-]+/], ["session scratch path", /\/tmp\/claude-\d+/],
  ["email", /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/], ["api key", /\bsk-[A-Za-z0-9_-]{16,}/],
  ["jwt", /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/], ["bearer", /Bearer\s+[A-Za-z0-9._-]{16,}/i],
  ["google key", /\bAIza[0-9A-Za-z_-]{20,}/], ["vendor credential store", /\.gemini\/antigravity-cli/],
];
const hits = FORBIDDEN.filter(([, r]) => r.test(text)).map(([n]) => n);
console.log(JSON.stringify({ out: out!.split("/").slice(-3).join("/"), lines: lines.length, bytes: text.length, dropped, hits }));
