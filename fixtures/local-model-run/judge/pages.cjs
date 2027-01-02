// node pages.cjs <finished project> <folder for screenshots> : opens the two pages in a real browser. Needs playwright and bun.
const { chromium } = require("playwright"), { spawn, spawnSync } = require("node:child_process"), fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const project = path.resolve(process.argv[2]), shots = path.resolve(process.argv[3]);
fs.mkdirSync(shots, { recursive: true });
const result = { app: {}, game: {} };
const check = async (part, name, run) => { try { const r = await run(); result[part][name] = r === undefined || r === true ? "ok" : `no: ${JSON.stringify(r)}`; } catch (e) { result[part][name] = `no: ${String(e.message).split("\n")[0]}`; } };
const watch = (page, seen) => { page.on("pageerror", (e) => seen.push(`error ${e.message}`)); page.on("request", (r) => { if (!/^(http:\/\/127\.0\.0\.1|file:|data:|blob:)/.test(r.url())) seen.push(`request ${r.url()}`); }); page.on("dialog", (d) => { seen.push("dialog"); d.dismiss(); }); };
const wide = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
(async () => {
  const browser = await chromium.launch(), seen = [];
  const port = 20000 + Math.floor(Math.random() * 20000), db = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "judge-")), "a.db"), base = `http://127.0.0.1:${port}`;
  const server = spawn("bun", ["apps/expenses/server.ts", "--port", String(port), "--db", db], { cwd: project, stdio: "ignore" });
  for (let i = 0; i < 50; i++) { try { await fetch(base); break; } catch { await new Promise((r) => setTimeout(r, 200)); } }
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 }, deviceScaleFactor: 2 }); watch(page, seen); page.setDefaultTimeout(5000);
  const today = new Date(), month = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, "0")}`, add = async (day, amount, category, note) => { await page.fill("[name=date]", `${month}-${day}`); await page.fill("[name=amount]", amount); const c = page.locator("[name=category]").first(); if ((await c.evaluate((e) => e.tagName)) === "SELECT") await c.selectOption({ index: 1 }); else await c.fill(category); await page.fill("[name=note]", note); await page.locator("form:has([name=amount]) [type=submit], form:has([name=amount]) button:not([type=button])").first().click(); await page.waitForTimeout(500); };
  const text = (q) => page.locator(q).innerText(), plain = (s) => s.replace(/[^\d.,]/g, "").replace(",", ".");
  await check("app", "opens", async () => { await page.goto(base); await page.screenshot({ path: `${shots}/app-empty.png`, fullPage: true }); });
  await check("app", "adds 12,34 and 7.66 and shows 20.00 without a reload", async () => { await page.fill("#month", month); await page.evaluate(() => { window.__same = 1; }); await add("03", "12,34", "Food", "bread"); await add("04", "7.66", "Travel", "<img src=x onerror=alert(1)>"); const t = plain(await text("#total")); return t === "20.00" && (await page.evaluate(() => window.__same)) === 1 ? true : t; });
  await check("app", "table shows both, the note as text", async () => { const t = await text("#expenses"); return t.includes("bread") && t.includes("<img src=x") && (await page.locator("#expenses img").count()) === 0 ? true : t; });
  await check("app", "chart has two shapes or more", async () => { const n = await page.locator("#chart rect, #chart path, #chart circle").count(); return n >= 2 ? true : n; });
  await check("app", "a wrong amount gives a message and adds nothing", async () => { const before = (await (await fetch(`${base}/api/expenses`)).json()).total, was = await text("body"); await add("05", "abc", "Food", "wrong"); const after = (await (await fetch(`${base}/api/expenses`)).json()).total, native = await page.evaluate(() => [...document.querySelectorAll("input")].some((i) => !i.validity.valid)); return before === after && ((await text("body")) !== was || native) ? true : { before, after }; });
  await check("app", "another month is empty", async () => { await page.fill("#month", "2020-01"); await page.waitForTimeout(500); const t = await text("#expenses"); await page.fill("#month", month); await page.waitForTimeout(500); return !t.includes("bread"); });
  await check("app", "after a reload the data is there", async () => { await page.reload(); await page.waitForTimeout(500); return (await text("#expenses")).includes("bread"); });
  await page.screenshot({ path: `${shots}/app.png`, fullPage: true }).catch(() => {});
  await check("app", "no sideways scrolling at 375 pixels", async () => { await page.setViewportSize({ width: 375, height: 740 }); await page.waitForTimeout(200); await page.screenshot({ path: `${shots}/app-phone.png`, fullPage: true }); const w = await wide(page); return w <= 0 ? true : w; });
  await check("app", "no script errors, no other servers, no dialog", async () => seen.length === 0 ? true : seen); server.kill();

  const html = `${project}/apps/blocks/dist/index.html`, bad = [];
  spawnSync("bun", ["apps/blocks/build.ts"], { cwd: project });
  const g = await (await browser.newContext({ viewport: { width: 1100, height: 800 }, deviceScaleFactor: 2 })).newPage(); watch(g, bad); g.setDefaultTimeout(5000);
  const game = () => g.evaluate(() => JSON.parse(JSON.stringify(window.game))), key = async (k, n = 1) => { for (let i = 0; i < n; i++) { await g.keyboard.press(k); await g.waitForTimeout(30); } };
  const start = async () => { if (await g.evaluate(() => typeof window.game === "object" && window.game !== null)) { const a = JSON.stringify((await game()).piece); await key("ArrowLeft"); if (JSON.stringify((await game()).piece) !== a) return; } for (const b of await g.locator("button").all()) if (/start|play|begin/i.test(await b.innerText().catch(() => "")) && await b.isVisible()) { await b.click(); await g.waitForTimeout(150); return; } await key("Enter"); await g.waitForTimeout(150); };
  const xs = (s) => Math.min(...s.piece.cells.map((c) => c[0]));
  await check("game", "opens from disk and starts", async () => { await g.goto(`file://${html}?seed=7`); await g.waitForTimeout(300); await g.screenshot({ path: `${shots}/game-start.png` }); await start(); return !(await game()).over; });
  await check("game", "left and right move the piece", async () => { await key("ArrowLeft", 12); const a = xs(await game()); await key("ArrowRight"); const b = xs(await game()); return a === 0 && b === 1 ? true : { a, b }; });
  await check("game", "the clock moves the piece", async () => { const y = (s) => Math.min(...s.piece.cells.map((c) => c[1])), a = y(await game()); await g.waitForTimeout(1300); const b = y(await game()); return b > a ? true : { a, b }; });
  await check("game", "P pauses, P goes on", async () => { await key("p"); const a = JSON.stringify(await game()); await g.waitForTimeout(1300); const b = JSON.stringify(await game()); await key("p"); await g.waitForTimeout(1300); const c = JSON.stringify(await game()); return a === b && b !== c; });
  await check("game", "space drops and scores, C holds", async () => { await key("Space"); await key("c"); const s = await game(); return s.score > 0 && s.held !== null && s.board.join("").replaceAll(".", "").length >= 4 ? true : s; });
  await check("game", "the numbers on the page are the game's", async () => { await g.waitForTimeout(100); const s = await game(), n = async (id) => Number((await g.locator(`#${id}`).innerText()).replace(/\D/g, "")); return (await n("score")) === s.score && (await n("lines")) === s.lines && (await n("level")) === s.level; });
  await check("game", "the board is drawn in several colours", async () => { const n = await g.evaluate(() => { const c = document.querySelector("canvas#board"), d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data, s = new Map(); for (let i = 0; i < d.length; i += 4) { const k = `${d[i] >> 4},${d[i + 1] >> 4},${d[i + 2] >> 4}`; s.set(k, (s.get(k) ?? 0) + 1); } return [...s.values()].filter((v) => v > d.length / 4 / 400).length; }); return n >= 3 ? true : n; });
  // Plays by trying every place for the piece in the page, so that rows really go away.
  await check("game", "can be played to full rows", async () => {
    for (let i = 0; i < 60 && (await game()).lines < 4 && !(await game()).over; i++) {
      const s = await game();
      const plan = JSON.parse(spawnSync("bun", ["-e", `const {act}=await import(process.argv[1]);const s=JSON.parse(process.argv[2]);let best=[1e9];for(let r=0;r<4;r++)for(let x=-6;x<7;x++){let g=s;for(let i=0;i<r;i++)g=act(g,"rotate");for(let i=0;i<Math.abs(x);i++)g=act(g,x<0?"left":"right");g=act(g,"drop");let h=0,holes=0;for(let c=0;c<10;c++){let top=false;for(let y=0;y<20;y++){if(g.board[y][c]!=="."){if(!top)h+=(20-y)**1.5;top=true}else if(top)holes++}}const v=h+holes*60-(g.lines-s.lines)*200+(g.over?1e6:0);if(v<best[0])best=[v,r,x]}console.log(JSON.stringify(best))`, `${project}/apps/blocks/engine.ts`, JSON.stringify(s)]).stdout.toString());
      await key("ArrowUp", plan[1]); await key(plan[2] < 0 ? "ArrowLeft" : "ArrowRight", Math.abs(plan[2])); if (i === 14) await g.screenshot({ path: `${shots}/game.png` }); await key("Space");
    }
    const s = await game(); return s.lines >= 4 ? true : { lines: s.lines, over: s.over }; });
  await check("game", "the end is shown and the best score stays", async () => { for (let i = 0; i < 80 && !(await game()).over; i++) await key("Space"); await g.waitForTimeout(300); await g.screenshot({ path: `${shots}/game-over.png` }); const s = await game(), n = async () => Number((await g.locator("#best").innerText()).replace(/\D/g, "")), a = await n(); await g.reload(); await g.waitForTimeout(300); const b = await n(); return s.over && a === s.score && b === a ? true : { over: s.over, score: s.score, a, b }; });
  await check("game", "R starts a new game", async () => { await start(); await key("Space", 2); await key("r"); await g.waitForTimeout(100); const s = await game(); return s.score === 0 && !s.over ? true : s; });
  await check("game", "phone: fits in 375 pixels and has buttons", async () => { await g.setViewportSize({ width: 375, height: 740 }); await g.reload(); await g.waitForTimeout(200); await start(); await g.screenshot({ path: `${shots}/game-phone.png` }); const w = await wide(g), n = await g.locator("button:visible").count(); return w <= 0 && n >= 4 ? true : { w, n }; });
  await check("game", "no script errors, no other servers", async () => bad.length === 0 ? true : bad);
  await browser.close(); fs.writeFileSync(`${shots}/pages.json`, JSON.stringify(result, null, 1)); console.log(JSON.stringify(result, null, 1));
})();
