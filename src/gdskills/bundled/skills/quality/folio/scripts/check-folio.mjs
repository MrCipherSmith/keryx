#!/usr/bin/env node
// Checks one folio page: the viewer's limits from the source, then the render in headless Chrome
// (sandboxed, no network, as the viewer shows it) at 360 and 1280 px, light and dark, and the PDF.
//
//   bun check-folio.mjs <page.html> [--out <dir>]
//
// ERROR breaks the page for a reader and exits 1. LOOK needs eyes: read it, then decide.
// Screenshots and the PDF go to --out (default: a new temporary directory).
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const MAX_BYTES = 8 * 1024 * 1024;
const DATA_URL = /data:[a-z]+\/[a-z0-9.+-]+[^"')\s]*/gi;

const BLOCKED_CALLS = [
  [/\b(?:localStorage|sessionStorage|indexedDB)\b|document\.cookie/, "browser storage throws in the viewer; keep state in memory"],
  [/\bfetch\s*\(|XMLHttpRequest|\bWebSocket\b|EventSource|sendBeacon/, "the viewer has no network; put the data in the page"],
  [/\beval\s*\(|new\s+Function\s*\(/, "eval is blocked"],
  [/new\s+(?:Shared)?Worker\s*\(/, "workers are blocked"],
  [/(?<![\w.])(?:window\.)?(?:alert|confirm|prompt)\s*\((?![^)]*\)\s*\{)|window\.open\s*\(/, "dialogs and popups are blocked"],
];

/** Findings that need only the source. */
export function checkSource(html, bytes = Buffer.byteLength(html)) {
  const errors = [];
  const looks = [];
  const source = html.replace(DATA_URL, "data:").replace(/<!--[\s\S]*?-->/g, "");
  const css = [...source.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1]).join("\n").replace(/\/\*[\s\S]*?\*\//g, "");
  const js = [...source.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]).join("\n");
  const markup = source.replace(/<(style|script)[^>]*>[\s\S]*?<\/\1>/gi, "");

  if (bytes > MAX_BYTES) errors.push(`file is ${(bytes / 1048576).toFixed(1)} MiB; the limit is 8`);
  if (!/<title>[^<]*\S[^<]*<\/title>/i.test(source)) errors.push("no <title>; it is the name in the folio list");
  if (!/<html[^>]*\slang=/i.test(source)) errors.push("no lang on <html>");
  if (!/<meta[^>]*name=["']?viewport/i.test(source)) errors.push("no viewport meta");
  if (!/<meta[^>]*charset=["']?utf-8/i.test(source)) errors.push("no <meta charset=utf-8>");

  const resources = [
    ...markup.matchAll(/<(?:img|script|iframe|source|video|audio|embed|object|image|use)\b[^>]*?\s(?:src|srcset|href|data)=["']([^"'#][^"']*)["']/gi),
    ...source.matchAll(/<script\b[^>]*?\ssrc=["']([^"']+)["']/gi),
    ...markup.matchAll(/<link\b[^>]*?\shref=["']([^"']+)["']/gi),
    ...css.matchAll(/url\(\s*["']?([^"')#][^"')]*)/gi),
    ...css.matchAll(/@import\s+["']([^"']+)/gi),
  ].map((m) => m[1].trim()).filter((url) => !url.startsWith("data:"));
  for (const url of new Set(resources)) errors.push(`loads ${url.slice(0, 90)}; the viewer has no network, inline it`);

  for (const [pattern, why] of BLOCKED_CALLS) {
    const hit = pattern.exec(js);
    if (hit) errors.push(`script uses ${hit[0].trim()}: ${why}`);
  }
  if (/<iframe\b/i.test(markup)) errors.push("iframes are blocked");
  if (/<form\b[^>]*\saction=/i.test(markup)) errors.push("form submits are blocked");

  if (!/@media[^{]*\bprint\b/.test(css)) errors.push("no @media print rules; the page is exported to PDF");
  if (!/@page\b/.test(css)) errors.push("no @page size and margins");
  if (!/prefers-color-scheme/.test(css) && !/light-dark\(/.test(css)) errors.push("no dark theme (prefers-color-scheme)");
  if (/outline\s*:\s*(?:none|0)\b/.test(css) && !/:focus-visible/.test(css)) errors.push("outline removed with no :focus-visible style");
  if (/(?:animation|transition)(?:-name)?\s*:/.test(css) && !/prefers-reduced-motion/.test(css)) errors.push("motion with no prefers-reduced-motion branch");

  for (const [, href, inner] of markup.matchAll(/<a\b[^>]*?\shref=["'](https?:[^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const host = href.replace(/^https?:\/\/(?:www\.)?/, "").split(/[/?#]/)[0];
    if (!inner.replace(/<[^>]+>/g, "").includes(host)) looks.push(`link to ${host} does not open in the viewer and its address is not in the text`);
  }

  if (/@media\s*\(\s*(?:max-|min-)?width/.test(css)) looks.push("a width rule without screen or print: A4 is about 680px wide, so paper may get the phone layout");
  if (/background-clip\s*:\s*text/.test(css)) looks.push("gradient text");
  if (/text-transform\s*:\s*uppercase/.test(css)) looks.push("uppercase labels: keep one only where it carries information");
  if (/\p{Extended_Pictographic}/u.test([...markup.matchAll(/<h[1-6][^>]*>([\s\S]*?)<\/h[1-6]>/gi)].map((m) => m[1]).join(" "))) looks.push("emoji in a heading");
  for (const [, selector] of css.matchAll(/([^{}]+)\{[^{}]*border-(?:left|inline-start|top)\s*:\s*[3-9]px/g)) looks.push(`edge of 3px or more on ${selector.trim()}: only for a state, never as decoration`);
  if (/→|&rarr;/.test(markup)) looks.push("arrows in text: keep one only where it means a step or a change");
  return { errors, looks };
}

/** Runs inside the page, through toString(), so it uses nothing from this module. */
function measure() {
  const name = (el) => el.tagName.toLowerCase() + (el.id ? `#${el.id}` : "") + (typeof el.className === "string" && el.className ? `.${el.className.trim().split(/\s+/).join(".")}` : "");
  const ownText = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data).join(" ").replace(/\s+/g, " ").trim();
  const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const rgba = (color) => {
    canvas.clearRect(0, 0, 1, 1);
    canvas.fillStyle = color;
    canvas.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
    return [r, g, b, a / 255];
  };
  const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
  const light = ([r, g, b]) => [r, g, b].map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
  const ratio = (a, b) => (Math.max(light(a), light(b)) + 0.05) / (Math.min(light(a), light(b)) + 0.05);
  /** The colour behind an element, or null when a picture or gradient makes it unknowable here. */
  const ground = (el) => {
    const layers = [];
    for (let node = el; node; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.backgroundImage !== "none") return null;
      const color = rgba(style.backgroundColor);
      if (color[3] > 0) layers.push(color);
      if (color[3] === 1) break;
    }
    const dark = matchMedia("(prefers-color-scheme: dark)").matches && /dark/.test(getComputedStyle(document.documentElement).colorScheme);
    return layers.reverse().reduce((under, top) => over(top, under), dark ? [18, 18, 18, 1] : [255, 255, 255, 1]);
  };
  const boxed = (el) => {
    const s = getComputedStyle(el);
    if (s.display.startsWith("inline") || /^(TD|TH|TR|TABLE|THEAD|TBODY|PRE|CODE|BUTTON|INPUT|SELECT|BODY|HTML)$/.test(el.tagName)) return false;
    const sides = ["Top", "Right", "Bottom", "Left"].filter((side) => parseFloat(s[`border${side}Width`]) > 0 && s[`border${side}Style`] !== "none" && rgba(s[`border${side}Color`])[3] > 0).length;
    const filled = rgba(s.backgroundColor)[3] > 0 && parseFloat(s.paddingLeft) > 0 && el.getBoundingClientRect().width < innerWidth * 0.95;
    return sides === 4 || filled;
  };

  const width = document.documentElement.clientWidth;
  const wide = [];
  const low = new Map();
  const small = new Map();
  const sizes = new Set();
  const families = new Set();
  const boxes = [];
  const texts = [];
  for (const el of [document.body, ...document.body.querySelectorAll("*")]) {
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    const style = getComputedStyle(el);
    if (style.visibility === "hidden") continue;
    // Text kept for screen readers only is clipped away and takes no room on the page.
    let clipped = false;
    let scroller = false;
    for (let node = el; node && node !== document.body; node = node.parentElement) {
      const box = getComputedStyle(node);
      if (box.clipPath !== "none" || box.clip !== "auto" || (box.overflowX === "hidden" && node.clientWidth <= 1)) clipped = true;
    }
    if (clipped) continue;
    for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
      if (getComputedStyle(node).overflowX !== "visible") { scroller = true; break; }
    }
    if (!scroller && rect.right > width + 1) wide.push(`${name(el)} ends at ${Math.round(rect.right)}`);
    if (/hidden|clip/.test(style.overflowX) && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 1 && el.textContent.trim()) wide.push(`${name(el)} cuts ${el.scrollWidth - el.clientWidth}px of its content`);
    if (!(el instanceof SVGElement) && boxed(el)) boxes.push(el);
    const text = ownText(el);
    if (!text || el.closest("[aria-hidden=true]")) continue;
    let size = parseFloat(style.fontSize);
    if (el instanceof SVGElement && el.getScreenCTM) size *= Math.abs(el.getScreenCTM()?.a ?? 1);
    sizes.add(Math.round(size));
    families.add(style.fontFamily.split(",")[0].replace(/["']/g, ""));
    if (!scroller && style.position !== "absolute" && el.clientWidth > 1 && el.scrollWidth > el.clientWidth + 2 && style.overflowX === "visible") wide.push(`${name(el)} text runs ${el.scrollWidth - el.clientWidth}px out of its column`);
    for (const node of el.childNodes) {
      if (node.nodeType !== 3 || !node.data.trim()) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      for (const line of range.getClientRects()) texts.push([el, line, text]);
    }
    if (size < 12) small.set(name(el), `${name(el)} ${size.toFixed(1)}px "${text.slice(0, 30)}"`);
    // SVG text sits on shapes this cannot see through; it is left to the screenshots.
    if (el instanceof SVGElement) continue;
    const back = ground(el);
    if (back === null) continue;
    const contrast = ratio(over(rgba(style.color), back), back);
    const large = size >= 24 || (size >= 18.66 && parseInt(style.fontWeight, 10) >= 700);
    if (contrast < (large ? 3 : 4.5)) low.set(name(el), `${name(el)} ${contrast.toFixed(2)}:1 "${text.slice(0, 30)}"`);
  }
  // Glyph boxes are taller than the glyphs, so only a deep overlap counts.
  const crossed = new Set();
  for (const [i, [a, one, first]] of texts.entries()) {
    for (const [b, two, second] of texts.slice(i + 1)) {
      if (a === b || a.contains(b) || b.contains(a)) continue;
      const across = Math.min(one.right, two.right) - Math.max(one.left, two.left);
      const down = Math.min(one.bottom, two.bottom) - Math.max(one.top, two.top);
      if (across > 3 && down > Math.min(one.height, two.height) * 0.5) crossed.add(`"${first.slice(0, 24)}" and "${second.slice(0, 24)}"`);
    }
  }
  const fonts = new Set([...document.fonts].map((face) => face.family.replace(/["']/g, "")));
  return {
    width, scrollWidth: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight,
    wide: wide.slice(0, 8), crossed: [...crossed].slice(0, 6), low: [...low.values()].slice(0, 12), small: [...small.values()].slice(0, 6), sizes: [...sizes].sort((a, b) => a - b),
    embedded: [...families].filter((family) => fonts.has(family)), system: [...families].filter((family) => !fonts.has(family)),
    boxes: boxes.length, nested: boxes.filter((el) => boxes.some((other) => other !== el && other.contains(el))).length,
  };
}

/** Runs inside the page with print media on: text a PDF reader will not get. */
function hiddenText() {
  return [...document.body.querySelectorAll("*")]
    .filter((el) => !/^(script|style|template|noscript|title|desc)$/i.test(el.tagName))
    .map((el) => [el, [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.data).join(" ").trim()])
    .filter(([el, text]) => text && !el.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
    .map(([el, text]) => `${el.tagName.toLowerCase()} "${text.replace(/\s+/g, " ").slice(0, 50)}"`);
}

// What the viewer enforces: opaque origin, scripts allowed, no network.
const CSP = "sandbox allow-scripts; default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; base-uri 'none'; form-action 'none'";
const PART = 1600;
// The text width of A4 with 15 mm margins.
const PRINT_WIDTH = 680;
const PAGE_URL = "http://folio.invalid/";

export function findChrome(env = process.env) {
  const paths = [
    env.CHROME_PATH,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium", "/opt/pw-browsers/chromium",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  ];
  return paths.find((candidate) => candidate && existsSync(candidate)) ?? null;
}

/** One headless Chrome, driven over the DevTools protocol. */
async function openChrome(binary, work) {
  const root = process.getuid?.() === 0 ? ["--no-sandbox"] : [];
  const child = spawn(binary, ["--headless", "--disable-gpu", "--hide-scrollbars", "--no-first-run", "--remote-debugging-port=0", `--user-data-dir=${work}`, ...root, "about:blank"], { stdio: "ignore" });
  const exited = new Promise((resolve) => { child.once("exit", resolve); child.once("error", resolve); });
  const close = async () => { child.kill(); await exited; };
  try {
    const portFile = path.join(work, "DevToolsActivePort");
    const deadline = Date.now() + 20_000;
    while (!existsSync(portFile) || !readFileSync(portFile, "utf8").includes("\n")) {
      if (Date.now() > deadline || child.exitCode !== null) throw new Error(`${binary} did not start`);
      await sleep(50);
    }
    const port = readFileSync(portFile, "utf8").split("\n")[0];
    const target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((entry) => entry.type === "page");
    const socket = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = () => reject(new Error("no DevTools connection")); });
    const waiting = new Map();
    const listeners = new Map();
    let last = 0;
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(data);
      if (message.id === undefined) return listeners.get(message.method)?.(message.params);
      const { resolve, reject } = waiting.get(message.id);
      waiting.delete(message.id);
      return message.error ? reject(new Error(message.error.message)) : resolve(message.result);
    };
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++last;
      const timer = setTimeout(() => reject(new Error(`${method} got no answer in 30 s`)), 30_000);
      waiting.set(id, { resolve: (value) => { clearTimeout(timer); resolve(value); }, reject: (error) => { clearTimeout(timer); reject(error); } });
      socket.send(JSON.stringify({ id, method, params }));
    });
    return { send, on: (method, listener) => listeners.set(method, listener), close };
  } catch (error) {
    await close();
    throw error;
  }
}

async function checkRender(binary, html, out) {
  const errors = new Set();
  const looks = new Set();
  const facts = [];
  const work = mkdtempSync(path.join(tmpdir(), "folio-check-"));
  const { send, on, close } = await openChrome(binary, work).catch((error) => { rmSync(work, { recursive: true, force: true }); throw error; });
  const run = async (fn) => {
    const { result, exceptionDetails } = await send("Runtime.evaluate", { expression: `(${fn.toString()})()`, returnByValue: true, awaitPromise: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  const save = (name, data) => writeFileSync(path.join(out, name), Buffer.from(data, "base64"));
  try {
    const body = Buffer.from(html).toString("base64");
    on("Fetch.requestPaused", ({ requestId, request }) => {
      if (request.url === PAGE_URL) void send("Fetch.fulfillRequest", { requestId, responseCode: 200, body, responseHeaders: [{ name: "Content-Type", value: "text/html; charset=utf-8" }, { name: "Content-Security-Policy", value: CSP }] });
      else void send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" });
    });
    on("Runtime.exceptionThrown", ({ exceptionDetails: e }) => errors.add(`script error: ${(e.exception?.description ?? e.text).split("\n")[0]}`));
    on("Log.entryAdded", ({ entry }) => { if (entry.level === "error" && !entry.text.includes("favicon")) errors.add(`blocked or failed: ${entry.text.slice(0, 160)}`); });
    for (const domain of ["Page", "Runtime", "Log"]) await send(`${domain}.enable`);
    await send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
    let loaded = () => {};
    on("Page.loadEventFired", () => loaded());
    const open = async (width, scheme, media = "", motion = "no-preference") => {
      await send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false });
      await send("Emulation.setEmulatedMedia", { media, features: [{ name: "prefers-color-scheme", value: scheme }, { name: "prefers-reduced-motion", value: motion }] });
      const load = new Promise((resolve) => { loaded = resolve; });
      await send("Page.navigate", { url: PAGE_URL });
      await Promise.race([load, sleep(10_000).then(() => { throw new Error("the page did not load in 10 s"); })]);
      await sleep(700); // the viewer prints soon after load, so what is not drawn by then is lost
    };
    for (const scheme of ["light", "dark"]) {
      for (const width of [360, 1280]) {
        const at = `${width}px ${scheme}`;
        await open(width, scheme);
        const seen = await run(measure);
        if (seen.scrollWidth > seen.width + 1) errors.add(`${at}: the page scrolls sideways (${seen.scrollWidth}px)${seen.wide.length ? `: ${seen.wide.join("; ")}` : ""}`);
        else for (const item of seen.wide) looks.add(`${width}px: ${item}`);
        for (const item of seen.crossed) errors.add(`${width}px: texts overlap: ${item}`);
        for (const item of seen.low) errors.add(`${scheme}: low contrast ${item}`);
        for (const item of seen.small) looks.add(`${width}px: small text ${item}`);
        if (scheme === "light") {
          facts.push(`${width}px: ${(seen.height / 900).toFixed(1)} screens of 900px, text sizes ${seen.sizes.join(" ")}, boxes ${seen.boxes} (${seen.nested} inside another)`);
          if (width === 1280) {
            facts.push(`typefaces: embedded ${seen.embedded.join(", ") || "none"}; system ${seen.system.join(", ") || "none"}`);
            if (seen.sizes.length > 5) looks.add(`${seen.sizes.length} text sizes; five are enough`);
            if (seen.embedded.length === 0) looks.add("no embedded typeface: every reader sees a different default font");
            if (seen.nested > 0) looks.add(`${seen.nested} boxes inside other boxes`);
          }
        }
        // One very tall picture is unreadable when opened whole.
        const parts = Math.min(Math.ceil(seen.height / PART), 12);
        for (let part = 0; part < parts; part++) {
          const clip = { x: 0, y: part * PART, width, height: Math.min(PART, seen.height - part * PART), scale: 1 };
          save(`${width}-${scheme}${parts > 1 ? `-${part + 1}` : ""}.png`, (await send("Page.captureScreenshot", { captureBeyondViewport: true, clip })).data);
        }
      }
    }
    // A reader may export from the dark theme: print from there.
    await open(PRINT_WIDTH, "dark", "print");
    const printed = await run(measure);
    for (const item of printed.wide) errors.add(`PDF: ${item} (at ${PRINT_WIDTH}px)`);
    for (const item of printed.crossed) errors.add(`PDF: texts overlap: ${item}`);
    for (const item of printed.low) errors.add(`PDF: low contrast ${item}`);
    for (const item of await run(hiddenText)) looks.add(`not in the PDF: ${item}`);
    // The file itself is made the way Keryx Desktop exports it.
    await open(1280, "light", "", "reduce");
    await send("Emulation.clearDeviceMetricsOverride");
    const pdf = (await send("Page.printToPDF", { preferCSSPageSize: true, printBackground: true, paperWidth: 8.27, paperHeight: 11.69 })).data;
    save("folio.pdf", pdf);
    facts.push(`PDF: ${(Buffer.from(pdf, "base64").toString("latin1").match(/\/Type\s*\/Page\b/g) ?? []).length} pages`);
  } finally {
    await close();
    rmSync(work, { recursive: true, force: true, maxRetries: 5 });
  }
  return { errors: [...errors], looks: [...looks], facts };
}

async function main(args) {
  const outAt = args.indexOf("--out");
  const given = outAt >= 0 ? args[outAt + 1] : undefined;
  const page = args.find((arg, i) => !arg.startsWith("--") && (outAt < 0 || i !== outAt + 1));
  if (page === undefined || (outAt >= 0 && given === undefined)) {
    console.error("usage: check-folio.mjs <page.html> [--out <dir>]");
    return 2;
  }
  const html = readFileSync(page, "utf8");
  const { errors, looks } = checkSource(html);
  const binary = findChrome();
  let facts = [];
  if (binary === null) facts.push("render: NOT RUN, no Chrome, Chromium or Edge found (set CHROME_PATH)");
  else {
    const out = given ?? mkdtempSync(path.join(tmpdir(), "folio-shots-"));
    mkdirSync(out, { recursive: true });
    const render = await checkRender(binary, html, out);
    errors.push(...render.errors);
    looks.push(...render.looks);
    facts = [...render.facts, `screenshots and folio.pdf: ${out}`];
  }
  for (const line of errors) console.log(`ERROR ${line}`);
  for (const line of looks) console.log(`LOOK  ${line}`);
  for (const line of facts) console.log(`      ${line}`);
  console.log(errors.length === 0 ? "no errors" : `${errors.length} errors`);
  return errors.length === 0 ? 0 : 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(`check failed, nothing above is a verdict: ${error.message}`);
      process.exit(2);
    },
  );
}
