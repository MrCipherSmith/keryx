// Redact one raw e2e driver log into a committed transcript.
// Usage: bun e2e-redact.ts <raw.jsonl> <out.jsonl> <scratch dir>
// - the scratch directory, the home directory and any /Users|/home path -> placeholders
// - e-mail addresses, bearer tokens, JWTs, API-key shapes -> placeholders
// - consecutive agent_message_chunk / agent_thought_chunk updates of one session are joined into one line
// - stderr notes are capped at 1 KiB
// It ends by checking the output against the private-data patterns and prints the hits (must be []).
import { readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";

const [inp, out, scratch] = process.argv.slice(2);
if (inp === undefined || out === undefined || scratch === undefined) {
  console.error("usage: bun e2e-redact.ts <raw.jsonl> <out.jsonl> <scratch dir>");
  process.exit(2);
}
const variants = [scratch, scratch.replace(/^\/private/, ""), `/private${scratch}`];
const scrub = (s: string): string => {
  let r = s;
  for (const v of variants) r = r.split(v).join("<scratch>");
  return r
    .split(homedir()).join("<home>")
    .replace(/\/(?:home|Users)\/[A-Za-z0-9._-]+/g, "<home>")
    .replace(/\/(?:private\/)?tmp\/claude-\d+\/[^"\s\\]*/g, "<tmp>")
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/g, "<email>")
    .replace(/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?:\.[A-Za-z0-9_-]+)?/g, "<jwt>")
    .replace(/Bearer\s+[A-Za-z0-9._-]{16,}/gi, "Bearer <token>")
    .replace(/\bsk-[A-Za-z0-9_-]{16,}/g, "<api-key>")
    .replace(/\brt\.[0-9]\.[A-Za-z0-9_-]{20,}/g, "<refresh-token>")
    .replace(/\bxai-[A-Za-z0-9]{20,}/g, "<api-key>");
};

interface Line { t: number; dir: string; msg?: { method?: string; params?: { sessionId?: string; update?: { sessionUpdate?: string; content?: { text?: string } } } }; event?: string; text?: string }
const raw = readFileSync(inp, "utf8").split("\n").filter((l) => l.trim().length > 0);
const outLines: string[] = [];
let chunk: { t: number; sessionId: string; kind: string; text: string } | undefined;
const flush = (): void => {
  if (chunk === undefined) return;
  outLines.push(scrub(JSON.stringify({ t: chunk.t, dir: "s2c", joined: chunk.kind, sessionId: chunk.sessionId, text: chunk.text })));
  chunk = undefined;
};
for (const l of raw) {
  let o: Line;
  try {
    o = JSON.parse(l) as Line;
  } catch {
    flush();
    outLines.push(scrub(l));
    continue;
  }
  const kind = o.msg?.method === "session/update" ? o.msg.params?.update?.sessionUpdate : undefined;
  if (kind === "agent_message_chunk" || kind === "agent_thought_chunk") {
    const sessionId = o.msg?.params?.sessionId ?? "";
    const text = o.msg?.params?.update?.content?.text ?? "";
    if (chunk !== undefined && chunk.kind === kind && chunk.sessionId === sessionId) chunk.text += text;
    else {
      flush();
      chunk = { t: o.t, sessionId, kind, text };
    }
    continue;
  }
  flush();
  if (o.event === "stderr" && typeof o.text === "string") o.text = o.text.slice(0, 1024);
  outLines.push(scrub(JSON.stringify(o)));
}
flush();
writeFileSync(out, outLines.join("\n") + "\n");
const text = outLines.join("\n");
const FORBIDDEN: Array<[string, RegExp]> = [
  ["home path", /\/(?:home|Users)\/[A-Za-z0-9._-]+/],
  ["session scratch path", /\/tmp\/claude-\d+/],
  ["email", /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+\.[A-Za-z]{2,}/],
  ["api key", /\bsk-[A-Za-z0-9_-]{16,}/],
  ["jwt", /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ["bearer", /Bearer\s+[A-Za-z0-9._-]{16,}/i],
  ["refresh token", /\brt\.[0-9]\.[A-Za-z0-9_-]{20,}/],
];
const hits = FORBIDDEN.filter(([, r]) => r.test(text)).map(([n]) => n);
console.log(JSON.stringify({ out: out.split("/").slice(-2).join("/"), lines: outLines.length, bytes: text.length, hits }));
