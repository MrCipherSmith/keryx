// Redact one OQ-14 wire for the evidence folder. Usage: bun redact-oq14.ts <in> <out>
// Same rules as lane 1B's probe/redact.ts --drop-deltas, plus: the scratch repo, $TMPDIR, the machine's
// remote-control server name and installation id, the bind9 build path in a DNS error.
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
const [inp, out] = process.argv.slice(2);
const SCRATCH = `${homedir()}/Library/Caches/keryx-oq14-scratch`;
const TMP = (process.env.TMPDIR ?? "/var/folders/none").replace(/\/$/, "");
const scrub = (s: string) => s
  .split(SCRATCH).join("<scratch>")
  .split(TMP).join("<tmpdir>")
  .split(homedir()).join("<home>")
  .replace(/\/(?:home|Users)\/[A-Za-z0-9._-]+/g, "<home>")
  .replace(/\/tmp\/claude-\d+/g, "<tmp>")
  .replace(/\/AppleInternal\/[^ "\\]*\/socket\.c:\d+/g, "<bind9 socket.c>")
  .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/g, "<email>");
let dropped = 0;
const lines = readFileSync(inp!, "utf8").split("\n").filter((l) => l.trim().length > 0).flatMap((line) => {
  let o: any;
  try { o = JSON.parse(line); } catch { return [scrub(line)]; }
  const m: string | undefined = o.msg?.method;
  if (m && /delta|outputDelta|tokenUsage|rateLimits|readState|patchUpdated|summaryPartAdded/i.test(m)) { dropped++; return []; }
  if (m === "account/updated") o.msg.params = "<redacted: account plan and auth mode>";
  if (m === "remoteControl/status/changed") o.msg.params = { ...o.msg.params, serverName: "<redacted>", installationId: "<redacted>" };
  if (o.msg?.result?.userAgent) o.msg.result.userAgent = "<redacted>";
  return [scrub(JSON.stringify(o))];
});
if (dropped > 0) lines.push(JSON.stringify({ note: `redaction: ${dropped} streaming delta/usage/rate-limit notifications dropped` }));
writeFileSync(out!, lines.join("\n") + "\n");
const text = lines.join("\n");
const FORBIDDEN: [string, RegExp][] = [
  ["home path", /\/(?:home|Users)\/[A-Za-z0-9._-]+/], ["session scratch path", /\/tmp\/claude-\d+/], ["var folders", /\/var\/folders\//],
  ["email", /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/], ["api key", /\bsk-[A-Za-z0-9_-]{16,}/],
  ["jwt", /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/], ["bearer", /Bearer\s+[A-Za-z0-9._-]{16,}/i],
  ["machine name", /PAI-[A-Z0-9]+/],
];
const hits = FORBIDDEN.filter(([, r]) => r.test(text)).map(([n]) => n);
console.log(JSON.stringify({ out: out!.split("/").slice(-2).join("/"), lines: lines.length, bytes: text.length, dropped, hits }));
