// bun data.ts <project> <judge dir>: the invented orders, and what a correct analysis must find in them.
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
const [out, hidden] = process.argv.slice(2) as [string, string];
let s = 20260214; const R = () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const I = (n: number) => Math.floor(R() * n), pick = <T,>(a: readonly T[]) => a[I(a.length)]!;
const wpick = <T,>(a: readonly (readonly [T, number])[]) => { let r = R() * a.reduce((n, x) => n + x[1], 0); for (const [v, w] of a) if ((r -= w) < 0) return v; return a[0]![0]; };
const cats = { Coffee: [6, 24], Tea: [4, 19], Kitchen: [15, 140], Garden: [8, 90], Lighting: [25, 220], Textiles: [12, 80] } as const;
const names = ["Alba", "Birch", "Cove", "Dune", "Ember", "Fjord", "Grove", "Harbor", "Iris", "Juniper"];
const products = Object.entries(cats).flatMap(([c, [lo, hi]], k) => names.map((n, i) => ({ sku: `${c.slice(0, 2).toUpperCase()}-${100 + k * 10 + i}`, name: `${n} ${c}`, category: c, cents: Math.round((lo + (hi - lo) * R()) * 100) })));
const pop = products.map((p) => [p, 0.3 + R() ** 3 * 4] as const);
const countries = [["DE", 30], ["FR", 18], ["NL", 14], ["AT", 9], ["PL", 11], ["GB", 10], ["US", 8]] as const;
const customers = Array.from({ length: 6000 }, (_, i) => { const country = wpick(countries); return { id: `C${10001 + i}`, country, email: i % 97 === 5 ? `qa${i}@example.test` : `user${i}@mail.example`, since: 0 }; });
const cpop = customers.map((c) => [c, 0.1 + R() ** 4 * 8] as const);
let acc = 0; const cum = cpop.map(([c, w]) => [c, (acc += w)] as const); const cust = () => { const r = R() * acc; let a = 0, b = cum.length - 1; while (a < b) { const m = (a + b) >> 1; if (cum[m]![1] > r) b = m; else a = m + 1; } return cum[a]![0]; };
const months = Array.from({ length: 12 }, (_, i) => `2026-${String(i + 1).padStart(2, "0")}`);
const rates: Record<string, Record<string, number>> = {}; for (const [i, m] of months.entries()) rates[m] = { EUR: 1, USD: +(0.86 + 0.02 * Math.sin(i)).toFixed(4), GBP: +(1.15 + 0.015 * Math.cos(i)).toFixed(4) };
interface Row { line: string; order: string; cust: string; sku: string; day: string; qty: number; price: string; cur: string; wh: string; status: string; upd: string; fmt: number }
const rows: Row[] = []; const facts: Record<string, unknown> = {};
const money = (c: number) => { const t = (c / 100).toFixed(2), [a, b] = t.split(".") as [string, string], g = (x: string) => a.replace(/\B(?=(\d{3})+(?!\d))/g, x); return wpick([[`${a}.${b}`, 6], [`${g(",")}.${b}`, 2], [`${g(" ")},${b}`, 2]] as const); };
let orderNo = 500001, lineNo = 1; const victim = products.find((p) => p.category === "Lighting" && p.cents > 9000)!; facts.victim = victim.sku;
for (let d = 0; d < 365; d++) {
  const date = new Date(Date.UTC(2026, 0, 1 + d)), day = date.toISOString().slice(0, 10), m = day.slice(0, 7), dow = date.getUTCDay(), mi = +day.slice(5, 7);
  const n = Math.round((52 + 14 * Math.sin((d / 365) * 6.28 - 1.2) + (mi >= 11 ? 30 : 0) + d * 0.03) * (dow === 0 || dow === 6 ? 1.25 : 1) * (0.85 + R() * 0.3));
  for (let k = 0; k < n; k++) {
    const c = cust(), cur = c.country === "US" ? "USD" : c.country === "GB" ? "GBP" : "EUR", wh = c.country === "US" || c.country === "GB" ? "West" : wpick([["North", 5], ["South", 4], ["West", 1]] as const);
    if (c.country === "FR" && day >= "2026-05-12" && day <= "2026-05-15") continue; // event 1: no order from France
    const order = `O${orderNo++}`, used = new Set<string>(), count = wpick([[1, 50], [2, 28], [3, 14], [4, 6], [5, 2]] as const);
    for (let j = 0; j < count; j++) {
      let p = wpick(pop); if (j > 0 && used.has("CO-103") && R() < 0.35) p = products.find((x) => x.sku === "KI-124")!; if (used.has(p.sku)) continue; used.add(p.sku);
      let cents = p.cents; if (p === victim && day >= "2026-09-08" && day <= "2026-09-10") cents = Math.round(cents / 100) || 1; // event 2: the price a hundred times too low
      if (p.category === "Tea" && day >= "2026-07-01") cents = Math.round(cents * 1.3); // event 4: tea costs more and sells worse
      if (p.category === "Tea" && day >= "2026-07-01" && R() < 0.45) continue;
      const price = money(Math.round(cents / rates[m]![cur]!)), qty = (p === victim && cents < 1000 ? 6 + I(20) : wpick([[1, 70], [2, 20], [3, 7], [6, 3]] as const));
      const line = `L${String(lineNo++).padStart(6, "0")}`, at = (x: number) => new Date(date.getTime() + x * 1000).toISOString().replace(".000", "");
      const base: Row = { line, order, cust: c.id, sku: p.sku, day, qty, price, cur, wh, status: R() < 0.04 ? "cancelled" : "paid", upd: at(I(80000)), fmt: wpick([[0, 7], [1, 2], [2, 1]] as const) };
      rows.push(base);
      if (R() < 0.03) { const u = { ...base, upd: at(90000 + I(900000)), status: R() < 0.3 ? "cancelled" : "paid", qty: base.qty + (R() < 0.3 ? 1 : 0), fmt: I(3) }; rows.push(u); if (R() < 0.3) rows.push({ ...u }); }
      let ret = p.category === "Textiles" ? 0.07 : 0.035; if (p.category === "Kitchen" && wh === "South" && day >= "2026-10-01") ret = 0.38; // event 3: broken goods from one warehouse
      if (base.status === "paid" && R() < ret) { const rd = new Date(Math.min(date.getTime() + (4 + I(18)) * 864e5, Date.UTC(2026, 11, 31))).toISOString().slice(0, 10); rows.push({ ...base, line: `L${String(lineNo++).padStart(6, "0")}`, day: rd, qty: -Math.max(1, I(qty + 1)), status: "returned", upd: `${rd}T12:00:00Z`, price: money(Math.round(cents / rates[m]![cur]!)) }); }
    }
  }
}
for (let i = rows.length - 1; i > 0; i--) { const j = Math.max(0, i - I(40)); [rows[i], rows[j]] = [rows[j]!, rows[i]!]; }
const show = (d: string, f: number) => { const [y, m, x] = d.split("-"); return f === 0 ? d : f === 1 ? `${x}.${m}.${y}` : `${m}/${x}/${y}`; }, q = (v: string) => (/[",]/.test(v) ? `"${v}"` : v);
mkdirSync(`${out}/data`, { recursive: true }); mkdirSync(hidden, { recursive: true });
writeFileSync(`${out}/data/orders.csv`, "line_id,order_id,customer_id,sku,ordered_on,quantity,unit_price,currency,warehouse,status,updated_at\n" + rows.map((r) => [r.line, r.order, r.cust, r.sku, show(r.day, r.fmt), r.qty, r.price, r.cur, r.wh, r.status, r.upd].map((v) => q(String(v))).join(",")).join("\n") + "\n");
writeFileSync(`${out}/data/products.csv`, "sku,name,category\n" + products.map((p) => `${p.sku},${p.name},${p.category}`).join("\n") + "\n");
writeFileSync(`${out}/data/customers.csv`, "customer_id,country,email\n" + customers.map((c) => `${c.id},${c.country},${c.email}`).join("\n") + "\n");
writeFileSync(`${out}/data/rates.csv`, "month,currency,eur\n" + months.flatMap((m) => ["EUR", "USD", "GBP"].map((c) => `${m},${c},${rates[m]![c]}`)).join("\n") + "\n");

// The correct answers, from the rules of the specification.
const last = new Map<string, Row>(); for (const r of rows) { const o = last.get(r.line); if (!o || r.upd > o.upd) last.set(r.line, r); }
const cOf = new Map(customers.map((c) => [c.id, c])), pOf = new Map(products.map((p) => [p.sku, p]));
const clean = [...last.values()].filter((r) => r.status !== "cancelled" && !cOf.get(r.cust)!.email.endsWith("@example.test")).sort((a, b) => (a.line < b.line ? -1 : 1)).map((r) => {
  const c = Math.round(Number(r.price.includes(",") && !r.price.includes(".") ? r.price.replaceAll(" ", "").replace(",", ".") : r.price.replaceAll(",", "")) * 100), e4 = Math.round(rates[r.day.slice(0, 7)]![r.cur]! * 10000);
  const unit = Math.floor((c * e4 * 2 + 10000) / 20000); return { ...r, unit, total: unit * r.qty }; });
const sumBy = <K,>(key: (r: (typeof clean)[0]) => K) => { const m = new Map<K, number>(); for (const r of clean) m.set(key(r), (m.get(key(r)) ?? 0) + r.total); return m; };
const top = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).map((x) => x[0]), r4 = (x: number) => Math.round(x * 1e4) / 1e4;
const pos = clean.filter((r) => r.qty > 0), days = new Map<string, Set<string>>(); for (const r of pos) (days.get(r.cust) ?? days.set(r.cust, new Set()).get(r.cust)!).add(r.day);
const gaps = [...days.values()].flatMap((d) => { const a = [...d].sort().map((x) => Date.parse(x) / 864e5); return a.slice(1).map((x, i) => x - a[i]!); }).sort((a, b) => a - b);
const pairs = new Map<string, number>(), byOrder = new Map<string, Set<string>>(); for (const r of pos) (byOrder.get(r.order) ?? byOrder.set(r.order, new Set()).get(r.order)!).add(r.sku);
for (const o of byOrder.values()) { const a = [...o].sort(); a.forEach((x, i) => a.slice(i + 1).forEach((y) => pairs.set(`${x}+${y}`, (pairs.get(`${x}+${y}`) ?? 0) + 1))); }
const gross = pos.reduce((n, r) => n + r.total, 0), byMonth = sumBy((r) => r.day.slice(0, 7));
const answers = { rows: clean.length, orders: new Set(clean.map((r) => r.order)).size, customers: new Set(clean.map((r) => r.cust)).size, net_cents: clean.reduce((n, r) => n + r.total, 0), gross_cents: gross, net_by_month: months.map((m) => byMonth.get(m)!), top_products: top(sumBy((r) => r.sku)).slice(0, 5),
  return_share: Object.fromEntries(Object.keys(cats).map((c) => { const of = clean.filter((r) => pOf.get(r.sku)!.category === c); return [c, r4(-of.filter((r) => r.qty < 0).reduce((n, r) => n + r.qty, 0) / of.filter((r) => r.qty > 0).reduce((n, r) => n + r.qty, 0))]; })),
  average_order_cents: Math.round(gross / byOrder.size), repeat_share: r4([...days.values()].filter((d) => d.size > 1).length / days.size), best_country: top(sumBy((r) => cOf.get(r.cust)!.country))[0], median_days_between: gaps.length % 2 ? gaps[gaps.length >> 1]! : (gaps[gaps.length / 2 - 1]! + gaps[gaps.length / 2]!) / 2, pairs: top(pairs).slice(0, 3) };
const sha = (v: unknown) => createHash("sha256").update(`keryx-bench ${typeof v === "string" ? v : JSON.stringify(v)}`).digest("hex");
const table = ["line_id,order_id,customer_id,sku,date,quantity,unit_cents,total_cents,warehouse", ...clean.map((r) => [r.line, r.order, r.cust, r.sku, r.day, r.qty, r.unit, r.total, r.wh].join(","))];
mkdirSync(`${out}/checks`, { recursive: true });
writeFileSync(`${out}/checks/data-sums.json`, JSON.stringify({ header: table[0], rows: clean.length, columns: Object.fromEntries(table[0]!.split(",").map((c, i) => [c, sha(table.slice(1).map((l) => l.split(",")[i]).join("\n"))])), answers: Object.fromEntries(Object.entries(answers).map(([k, v]) => [k, sha(k === "return_share" ? Object.entries(v as object).sort() : v)])) }, null, 1));
facts.events = ["no orders from FR 2026-05-12..15", `${victim.sku} (${victim.name}) at 1/100 of its price 2026-09-08..10, large quantities`, "returns of Kitchen from warehouse South about ten times as high from 2026-10-01", "Tea: price +30% from 2026-07-01, about 45% fewer lines"];
writeFileSync(`${hidden}/data-truth.json`, JSON.stringify({ answers, facts }, null, 1)); writeFileSync(`${hidden}/clean.csv`, table.join("\n") + "\n");
console.log(rows.length, "rows,", clean.length, "clean", JSON.stringify(answers).slice(0, 900), facts);
