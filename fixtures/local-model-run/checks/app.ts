// bun checks/app.ts <1-7>: starts the real server and asks it over HTTP. A stage runs the earlier ones too.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { done, project } from "./common";
const root = path.join(import.meta.dir, ".."), dir = `${root}/apps/expenses`, stage = Number(process.argv[2]);
const fail: string[] = project("apps/expenses"); let total = 0;
const scratch = mkdtempSync(path.join(tmpdir(), "expenses-"));
let proc: ReturnType<typeof Bun.spawn> | undefined, base = "";
async function start(db: string) {
  const s = Bun.serve({ port: 0, fetch: () => new Response("") }); const port = s.port; await s.stop(true);
  proc = Bun.spawn([process.execPath, `${dir}/server.ts`, "--port", String(port), "--db", `${scratch}/${db}`], { cwd: root, stdout: "ignore", stderr: "pipe" });
  base = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) { try { await fetch(`${base}/api/expenses`); return; } catch { await Bun.sleep(50); } if (proc.exitCode !== null) break; }
  const why = proc.exitCode === null ? "" : (await new Response(proc.stderr as ReadableStream).text()).slice(-1500);
  done([...fail, `the server does not answer on 127.0.0.1:${port}: ${why || "no connection in 5 seconds"}`], 1);
}
async function stop() { proc?.kill(); await proc?.exited; }
interface Answer { status: number; json: any; text: string; type: string }
async function ask(method: string, url: string, body?: unknown, raw = false): Promise<Answer> {
  try {
    const r = await fetch(base + url, { method, signal: AbortSignal.timeout(5000), ...(body === undefined ? {} : { body: raw ? String(body) : JSON.stringify(body), headers: { "content-type": raw ? "text/csv" : "application/json" } }) });
    const text = new TextDecoder("utf-8", { ignoreBOM: true }).decode(await r.arrayBuffer()); let json: any; try { json = JSON.parse(text); } catch {}
    return { status: r.status, json, text, type: r.headers.get("content-type") ?? "" };
  } catch (e) { return { status: 0, json: undefined, text: `no answer: ${e}`, type: "" }; }
}
const cut = (v: unknown) => { const s = typeof v === "string" ? v : JSON.stringify(v) ?? "nothing"; return s.length > 500 ? `${s.slice(0, 500)}…` : s; };
const same = (a: unknown, b: unknown): boolean => Bun.deepEquals(a, b);
function eq(what: string, got: unknown, want: unknown) { total++; if (!same(got, want)) fail.push(`${what}\n  expected ${cut(want)}\n  got      ${cut(got)}`); }
async function want(what: string, status: number, a: Promise<Answer>): Promise<Answer> { const r = await a; total++; if (r.status !== status) fail.push(`${what}: expected status ${status}, got ${r.status} ${cut(r.text)}`); else if (status === 400 || status === 404) { total++; if (typeof r.json?.error !== "string" || !r.json.error) fail.push(`${what}: the answer needs {"error": "..."}, got ${cut(r.text)}`); } return r; }
const add = async (date: string, amount_cents: number, category: string, note?: string) => (await ask("POST", "/api/expenses", { date, amount_cents, category, ...(note === undefined ? {} : { note }) })).json;
const list = async (q = "") => (await ask("GET", `/api/expenses${q}`)).json;
const brief = (items: any[] | undefined) => items?.map((e) => `${e.date} ${e.amount_cents} ${e.category} ${e.note}`);

await start("a.db");
try {
  // 1
  eq("an empty list", await list(), { items: [], total: 0 });
  const one = await want("add an expense", 201, ask("POST", "/api/expenses", { date: "2026-03-05", amount_cents: 1250, category: "  Food ", note: "bread" }));
  eq("the added expense", { ...one.json, id: typeof one.json?.id }, { id: "number", date: "2026-03-05", amount_cents: 1250, category: "Food", note: "bread" });
  const two = await add("2026-03-05", 300, "Café & Bar"), three = await add("2026-02-28", 99999, "Home", "100% of_it");
  eq("the note is \"\" when it is left out", two?.note, "");
  eq("newest first, for one date the highest id first", (await list())?.items?.map((e: any) => e.id), [two?.id, one.json?.id, three?.id]);
  const good = { date: "2026-03-05", amount_cents: 100, category: "x" };
  for (const [what, change] of Object.entries({ "no date": { date: undefined }, "30 February": { date: "2026-02-30" }, "a date with a time": { date: "2026-03-05T00:00:00Z" }, "month 13": { date: "2026-13-01" }, "amount 0": { amount_cents: 0 }, "a negative amount": { amount_cents: -5 }, "amount 1.5": { amount_cents: 1.5 }, "an amount as text": { amount_cents: "100" }, "a huge amount": { amount_cents: 100000001 }, "a blank category": { category: "   " }, "a category of 41 characters": { category: "a".repeat(41) }, "a category that is a number": { category: 5 }, "a note of 501 characters": { note: "n".repeat(501) }, "a note that is a list": { note: [] } })) await want(`add with ${what}`, 400, ask("POST", "/api/expenses", { ...good, ...change }));
  await want("a body that is no JSON", 400, ask("POST", "/api/expenses", "{oops", true)); await want("a body that is null", 400, ask("POST", "/api/expenses", null)); await want("a body that is a list", 400, ask("POST", "/api/expenses", [])); await want("an empty body", 400, ask("POST", "/api/expenses"));
  await want("an unknown path", 404, ask("GET", "/api/nothing"));
  eq("wrong requests add nothing", (await list())?.total, 3);
  await stop(); await start("a.db"); eq("the data after a restart", (await list())?.total, 3);
  // 2
  if (stage >= 2) {
    const put = await want("change one field", 200, ask("PUT", `/api/expenses/${two?.id}`, { note: "two Coffees" }));
    eq("only this field changed", put.json, { id: two?.id, date: "2026-03-05", amount_cents: 300, category: "Café & Bar", note: "two Coffees" });
    await want("change with a wrong date", 400, ask("PUT", `/api/expenses/${two?.id}`, { date: "x", note: "no" })); eq("a refused change changes nothing", (await list("?q=coffee"))?.total, 1);
    await want("change an unknown id", 404, ask("PUT", "/api/expenses/999999", { note: "x" })); await want("change with an id that is no number", 404, ask("PUT", "/api/expenses/abc", { note: "x" }));
    const gone = await add("2026-01-01", 5, "Tmp"); const del = await want("delete", 204, ask("DELETE", `/api/expenses/${gone?.id}`)); eq("delete answers without a body", del.text, ""); await want("delete again", 404, ask("DELETE", `/api/expenses/${gone?.id}`));
    eq("from and to are inclusive", (await list("?from=2026-02-28&to=2026-02-28"))?.total, 1); eq("from alone", (await list("?from=2026-03-05"))?.total, 2);
    eq("category with special characters", (await list(`?category=${encodeURIComponent("Café & Bar")}`))?.total, 1); eq("category is exact", (await list("?category=food"))?.total, 0);
    eq("q with %", (await list("?q=0%25"))?.total, 1); eq("q with _", (await list("?q=_"))?.total, 1); eq("q, upper case", (await list("?q=BREAD"))?.total, 1);
    const page = await list("?limit=1&offset=1"); eq("limit and offset", [page?.items?.length, page?.items?.[0]?.id, page?.total], [1, one.json?.id, 3]);
    for (const q of ["limit=0", "limit=501", "limit=x", "offset=-1", "offset=1.5", "from=2026-02-30", "to=yesterday"]) await want(`the filter ${q}`, 400, ask("GET", `/api/expenses?${q}`));
  }
  // 3
  if (stage >= 3) {
    const b = await want("set a budget", 200, ask("PUT", `/api/budgets/${encodeURIComponent("Café & Bar")}`, { limit_cents: 300 })); eq("the budget", b.json, { category: "Café & Bar", limit_cents: 300 });
    await ask("PUT", "/api/budgets/Food", { limit_cents: 1000 }); await ask("PUT", "/api/budgets/Travel", { limit_cents: 500 }); await ask("PUT", "/api/budgets/Gone", { limit_cents: 5 }); await want("remove a budget", 200, ask("PUT", "/api/budgets/Gone", { limit_cents: null }));
    for (const v of [-1, 1.5, "5", undefined]) await want(`a budget of ${v}`, 400, ask("PUT", "/api/budgets/Food", { limit_cents: v }));
    await add("2026-03-31", 1250, "Books"); await add("2026-04-01", 7, "Books");
    const s = await want("the summary", 200, ask("GET", "/api/summary?month=2026-03"));
    eq("the summary of 2026-03", s.json, { month: "2026-03", total_cents: 2800, by_category: [{ category: "Books", total_cents: 1250, limit_cents: null, over: false }, { category: "Food", total_cents: 1250, limit_cents: 1000, over: true }, { category: "Café & Bar", total_cents: 300, limit_cents: 300, over: false }, { category: "Travel", total_cents: 0, limit_cents: 500, over: false }] });
    for (const q of ["", "?month=2026-13", "?month=2026-3", "?month=x"]) await want(`the summary with "${q}"`, 400, ask("GET", `/api/summary${q}`));
  }
  // 4
  if (stage >= 4) {
    await stop(); await start("b.db");
    await add("2026-05-02", 1234, "Food", 'He said "hi", twice'); await add("2026-05-01", 5, "Café", "two\nlines"); await add("2026-06-01", 100000, "Rent", "");
    const csv = await want("the export", 200, ask("GET", "/api/export.csv")); const whole = 'date,amount,category,note\r\n2026-05-01,0.05,Café,"two\nlines"\r\n2026-05-02,12.34,Food,"He said ""hi"", twice"\r\n2026-06-01,1000.00,Rent,\r\n';
    eq("the exported text", csv.text.replace(/^\uFEFF/, ""), whole); total++; if (!csv.type.includes("text/csv")) fail.push(`the export has the type ${csv.type}`);
    eq("the export with from and to", (await ask("GET", "/api/export.csv?from=2026-05-02&to=2026-05-31")).text.replace(/^\uFEFF/, "").split("\r\n").length, 3);
    eq("importing its own export skips all", (await want("import", 200, ask("POST", "/api/import", whole, true))).json, { added: 0, skipped: 3, errors: [] });
    const mixed = '\uFEFFdate,amount,category,note\n2026-07-01,3.50,Bus,\n2026-07-01,3.50,Bus,\n2026-07-02,abc,Bus,\n2026-07-03,2,"Food, out","a\nb"\n2026-02-30,1.00,Bus,x\n2026-07-04,1.5,Bus,last';
    const got = (await want("import with wrong rows", 200, ask("POST", "/api/import", mixed, true))).json;
    eq("the import counts and the lines of the wrong rows", { added: got?.added, skipped: got?.skipped, lines: got?.errors?.map((e: any) => e.line), messages: got?.errors?.every((e: any) => typeof e.message === "string" && e.message) }, { added: 4, skipped: 0, lines: [4, 7], messages: true });
    eq("the imported rows", brief((await list("?from=2026-07-01"))?.items), ["2026-07-04 150 Bus last", "2026-07-03 200 Food, out a\nb", "2026-07-01 350 Bus ", "2026-07-01 350 Bus "]);
    for (const a of ["1.234", "-1", "1e3", "", "0.00", "1,5"]) eq(`an amount of "${a}" is a wrong row`, (await ask("POST", "/api/import", `date,amount,category,note\r\n2026-08-01,"${a}",X,\r\n`, true)).json?.errors?.length, 1);
    await want("a wrong header", 400, ask("POST", "/api/import", "day,sum\n2026-07-01,1", true)); await want("an empty file", 400, ask("POST", "/api/import", "", true));
  }
  // 5
  if (stage >= 5) {
    await stop(); await start("c.db");
    const r = await want("add a rule", 201, ask("POST", "/api/recurring", { day: 31, amount_cents: 90000, category: "Rent", note: "flat", from_month: "2026-01", to_month: "2026-04" }));
    total++; if (typeof r.json?.id !== "number") fail.push(`the rule needs its id, got ${cut(r.json)}`);
    await want("a rule without an end", 201, ask("POST", "/api/recurring", { day: 5, amount_cents: 999, category: "Music", from_month: "2026-02" }));
    for (const change of [{ day: 0 }, { day: 32 }, { day: 1.5 }, { from_month: "2026-13" }, { to_month: "2025-12" }, { amount_cents: 0 }, { category: "" }]) await want(`a rule with ${JSON.stringify(change)}`, 400, ask("POST", "/api/recurring", { day: 1, amount_cents: 1, category: "x", from_month: "2026-01", ...change }));
    eq("the rules", (await ask("GET", "/api/recurring")).json?.items?.length, 2);
    const run = async (month: string) => (await ask("POST", "/api/recurring/run", { month })).json?.added;
    eq("added for January, February, April, May", [await run("2026-01"), await run("2026-02"), await run("2026-04"), await run("2026-05")], [1, 2, 2, 1]);
    eq("the last day of shorter months", brief((await list("?category=Rent"))?.items), ["2026-04-30 90000 Rent flat", "2026-02-28 90000 Rent flat", "2026-01-31 90000 Rent flat"]);
    const feb = (await list("?category=Rent&to=2026-02-28&from=2026-02-01"))?.items?.[0]; await ask("DELETE", `/api/expenses/${feb?.id}`); const mus = (await list("?category=Music&to=2026-02-28"))?.items?.[0]; await ask("PUT", `/api/expenses/${mus?.id}`, { date: "2026-03-09", amount_cents: 1 });
    await stop(); await start("c.db"); eq("running February again adds nothing", await run("2026-02"), 0); await want("run with a wrong month", 400, ask("POST", "/api/recurring/run", { month: "2026-2" }));
  }
  // 6
  if (stage >= 6) {
    const page = await want("the page", 200, ask("GET", "/")); const html = page.text;
    for (const [what, ok] of [["the type text/html", page.type.includes("text/html")], ["a viewport for phones", /name=["']?viewport/.test(html)], ...["date", "amount", "category", "note"].map((n) => [`an input named ${n}`, new RegExp(`name=["']?${n}["'\\s>]`).test(html)]), ...["expenses", "total", "month", "chart"].map((n) => [`an element with id ${n}`, new RegExp(`id=["']?${n}["'\\s>]`).test(html)]), ["a submit button", /<button|type=["']?submit/i.test(html)], ["nothing from another server", !/(?:src|href|url)\s*[=(]\s*["']?(?:https?:)?\/\//i.test(html)]] as [string, boolean][]) { total++; if (!ok) fail.push(`the page lacks: ${what}`); }
    for (const m of html.matchAll(/<script(?![^>]*json)[^>]*>([\s\S]*?)<\/script>/gi)) { total++; try { new Bun.Transpiler({ loader: "js" }).transformSync(m[1]!); } catch (e) { fail.push(`a script of the page has a syntax error: ${String(e).slice(0, 300)}`); } }
  }
  // 7
  if (stage >= 7) {
    total += 2; if (!existsSync(`${dir}/README.md`) || readFileSync(`${dir}/README.md`, "utf8").length < 400) fail.push("apps/expenses/README.md is missing or nearly empty");
    const t = Bun.spawnSync([process.execPath, "test", "apps/expenses"], { cwd: root, timeout: 120_000 }); const out = t.stderr.toString() + t.stdout.toString();
    if (t.exitCode !== 0) fail.push(`bun test apps/expenses fails:\n${out.slice(-2500)}`); else if (Number(/(\d+) pass/.exec(out)?.[1] ?? 0) < 12) fail.push("bun test apps/expenses has fewer than 12 tests, so it cannot cover the seven parts");
  }
} finally { await stop(); rmSync(scratch, { recursive: true, force: true }); }
done(fail, total);
