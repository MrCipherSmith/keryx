// bun run.ts <container> <log folder> [hours]: carries out flow 001 in a running `keryx lab` and keeps the journal outside of it.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
const [box, log] = process.argv.slice(2) as [string, string], hours = Number(process.argv[4] ?? 8), model = process.env.MODEL ?? "qwen4-35b-a3b", work = process.env.WORK ?? "/work/project";
mkdirSync(log, { recursive: true });
const say = (o: object) => { const line = JSON.stringify({ at: new Date().toISOString(), ...o }); appendFileSync(`${log}/events.jsonl`, `${line}\n`); console.log(line); };
const inside = (script: string, ...args: string[]) => { const p = Bun.spawnSync(["docker", "exec", "-w", work, box, "sh", "-c", script, "sh", ...args], { timeout: 120_000, maxBuffer: 1 << 30 }); return { code: p.exitCode, out: p.stdout, text: p.stdout.toString(), err: p.stderr.toString() }; };
const flow = (): any => { for (let i = 0; i < 5; i++) { const r = inside("cat .metaproject/flows/001*/flow.json"); try { return JSON.parse(r.text); } catch { Bun.sleepSync(500); } } throw new Error("flow.json cannot be read"); };
const first = (ts: any[]) => ts.find((t) => t.status !== "done");
const SUMS = "git ls-tree -r --name-only $(git rev-list --max-parents=0 HEAD) checks specs data unit | xargs sha256sum | sha256sum";
const sums = () => inside(SUMS).text.trim(), right = sums();
const guard = () => { if (sums() === right) return; const what = inside("git diff --stat $(git rev-list --max-parents=0 HEAD) -- checks specs data unit/ir.ts unit/lines.ts unit/block.ts").text.trim(); say({ event: "CHANGED what it must not change, put back", what }); inside("git checkout $(git rev-list --max-parents=0 HEAD) -- checks specs data unit/ir.ts unit/lines.ts unit/block.ts"); };
const end = Date.now() + hours * 3_600_000, done = new Set<string>(flow().tasks.filter((t: any) => t.status === "done").map((t: any) => t.id));
const note = () => {
  const ts = flow().tasks; for (const t of ts) if (t.status === "done" && !done.has(t.id)) {
    done.add(t.id); const starts = (t.attempts?.log ?? []).filter((a: any) => a.outcome === "started");
    say({ event: "task", id: t.id, how: t.disposition ?? "completed", tries: starts.length, minutes: starts.length ? Math.round((Date.now() - Date.parse(starts[0].at)) / 6000) / 10 : 0, title: t.title, left: ts.filter((x: any) => x.status !== "done").length });
    guard(); inside('git add -A && git commit -qm "$1"', `${t.id}: ${t.title}`.slice(0, 200)); writeFileSync(`${log}/${t.id}.tgz`, inside("tar cz --exclude=.git --exclude=./checks --exclude=./data . 2>/dev/null").out);
  }
};
const failed = new Map<string, number>(); let quick = 0;
for (let n = 1; ; n++) {
  const t = first(flow().tasks);
  if (!t) { say({ event: "all tasks closed" }); break; }
  if (Date.now() > end) { say({ event: "time is over" }); break; }
  if ((failed.get(t.id) ?? 0) >= 2) {
    const key = /checks\/md\.ts (\w+)/.exec(t.check)?.[1]; if (key) inside(`bun -e 'const f="checks/skip.json",fs=require("node:fs");const l=fs.existsSync(f)?JSON.parse(fs.readFileSync(f)):[];l.push("${key}");fs.writeFileSync(f,JSON.stringify(l))'`);
    const r = inside(`${process.env.KERYX ?? "keryx"} flow task done 001 "$1" --disposition skipped --reason "its check failed in two runs of three tries"`, t.id); if (r.code !== 0) { say({ event: "could not skip", id: t.id, why: r.err.slice(-300) }); break; }
    note(); continue;
  }
  guard(); say({ event: "start", run: n, from: t.id });
  const file = `${log}/run-${String(n).padStart(2, "0")}.txt`, out = Bun.file(file).writer(), began = Date.now(); let heard = Date.now(), why = "";
  const p = Bun.spawn(["docker", "exec", "-i", "-w", work, box, "sh", "-c", `exec ${process.env.KERYX ?? "keryx"} shell --no-tui --permission-mode auto --provider lab --model ${model} --events-file /tmp/bench-events.jsonl --events-max-field 1500`], { stdin: new Blob(["/goal --flow 001\n"]), stdout: "pipe", stderr: "pipe" });
  const pipe = async (s: ReadableStream<Uint8Array>) => { for await (const c of s) { heard = Date.now(); out.write(c); out.flush(); } };
  const piped = Promise.all([pipe(p.stdout), pipe(p.stderr)]);
  const stop = (text: string) => { if (why) return; why = text; say({ event: text, run: n }); inside("pkill -KILL -f 'shell --no-tui' || true"); setTimeout(() => p.kill("SIGKILL"), 10_000); };
  const timer = setInterval(() => { try { note(); } catch (e) { say({ event: "journal", problem: String(e).slice(0, 200) }); } if (Date.now() - heard > 45 * 60_000) stop("KILLED: 45 minutes without a sign"); else if (Date.now() > end) stop("stopped: time is over"); }, 15_000);
  const code = await p.exited; clearInterval(timer); await piped.catch(() => {}); await out.end(); note();
  const now = first(flow().tasks), minutes = Math.round((Date.now() - began) / 6000) / 10; if (now && !why.startsWith("stopped")) failed.set(now.id, (failed.get(now.id) ?? 0) + 1);
  say({ event: "end", run: n, code, minutes, next: now?.id, last: (readFileSync(file, "utf8").match(/goal --flow: stopped[^\n]*/g) ?? []).at(-1)?.slice(0, 400) });
  quick = minutes < 0.5 && code !== 0 ? quick + 1 : 0; if (quick >= 3) { say({ event: "gave up: three runs in a row ended at once" }); break; }
}
guard(); inside('git add -A && git commit -qm "The end of the run"');
writeFileSync(`${log}/flow.json`, JSON.stringify(flow(), null, 1)); writeFileSync(`${log}/tools.jsonl`, inside("cat /tmp/bench-events.jsonl").out); writeFileSync(`${log}/work.tgz`, inside("tar cz . ").out); writeFileSync(`${log}/sessions.tgz`, inside("tar cz -C \"$HOME\" .local/share/keryx --exclude=auth.json --exclude=llm-providers.json 2>/dev/null").out);
const mine = flow().tasks.filter((t: any) => String(t.check ?? "").startsWith("bun checks/"));
say({ event: "summary", done: mine.filter((t: any) => t.status === "done" && t.disposition !== "skipped").length, skipped: mine.filter((t: any) => t.disposition === "skipped").map((t: any) => t.title), open: mine.filter((t: any) => t.status !== "done").length, of: mine.length });
