// `bun run dev:kit` — the UI kit gallery (src/components/kit.gallery.tsx) drawn with the app's real
// stylesheets, at http://127.0.0.1:1430. It reads the sources on every request, so a reload shows an
// edit to a token or a rule; an edit to a component needs the script restarted.
//
// `bun run dev/kit.tsx --out <file>` writes the page to a file instead of serving it.

import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { KitGallery } from "../src/components/kit.gallery";

const ROOT = join(import.meta.dir, "..", "src");
/** The order styles.css imports them in; the gallery's own few rules come last. */
const SHEETS = ["styles/tokens.css", "styles/themes.css", "styles/components.css", "styles.css"];

const GALLERY_CSS = `
body { margin: 0; background: var(--bg-canvas); color: var(--fg); font: var(--fs-md)/1.45 var(--font); }
.kit { max-width: 980px; margin: 0 auto; padding: var(--sp-5); }
.kit h1 { font-size: var(--fs-xl); margin: 0 0 var(--sp-4); }
.kit-bar { position: sticky; top: 0; z-index: 1; display: flex; gap: var(--sp-2); justify-content: flex-end; padding: var(--sp-2) var(--sp-5); background: var(--bg-canvas); border-bottom: 1px solid var(--border); }
.kit-section { margin: 0 0 var(--sp-5); padding: var(--sp-4); background: var(--bg-surface); border: 1px solid var(--border); border-radius: var(--r-lg); }
.kit-section h2 { font-size: var(--fs-lg); margin: 0 0 var(--sp-1); }
.kit-note { margin: 0 0 var(--sp-3); color: var(--fg-muted); font-size: var(--fs-sm); max-width: 72ch; }
.kit-row { display: flex; align-items: center; gap: var(--sp-3); min-height: 40px; }
.kit-label { flex: none; width: 76px; color: var(--fg-subtle); font-size: var(--fs-sm); }
.kit-items { display: flex; flex-wrap: wrap; align-items: center; gap: var(--sp-2); min-width: 0; }
.kit-stack { display: grid; gap: var(--sp-2); }
.kit-stack .inline-banner { margin: 0; }
.kit-swatch { display: inline-flex; align-items: flex-end; width: 76px; height: 44px; padding: 3px 5px; border: 1px solid var(--border); border-radius: var(--r-md); }
.kit-swatch i, .kit-space i, .kit-radius i { font-style: normal; font-size: 10px; color: var(--fg); background: var(--bg-surface); border-radius: 3px; padding: 0 3px; }
.kit-text { font-weight: 600; }
.kit-space { display: inline-flex; flex-direction: column; align-items: flex-start; gap: 4px; }
.kit-space b { display: block; height: 12px; background: var(--accent); border-radius: 2px; }
.kit-radius { display: inline-grid; place-items: center; width: 64px; height: 40px; background: var(--bg-sunken); border: 1px solid var(--border-strong); }
.kit-frame { border: 1px dashed var(--border-strong); border-radius: var(--r-md); }
/* A window for one Dialog. contain: layout makes this box the containing block of the dialog's fixed overlay, so the
   overlay fills the frame and not the page; paint clips it to the frame. */
.kit-stage { position: relative; height: 420px; contain: layout paint; background: var(--bg-canvas); border: 1px solid var(--border-strong); border-radius: var(--r-md); }
`;

function page(): string {
  // An @import would point at files this page does not serve; the sheets are inlined in order instead.
  const css = SHEETS.map((f) => readFileSync(join(ROOT, f), "utf8").replace(/@import[^;]+;/g, "")).join("\n");
  const body = renderToStaticMarkup(createElement(KitGallery));
  const toggle = `<div class="kit-bar"><button class="btn btn-sm" onclick="document.documentElement.dataset.theme='light'">Light</button><button class="btn btn-sm" onclick="document.documentElement.dataset.theme='dark'">Dark</button></div>`;
  const theme = `<script>document.documentElement.dataset.theme = new URLSearchParams(location.search).get("theme") === "dark" ? "dark" : "light";</script>`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>Keryx Desktop UI kit</title><style>${css}\n${GALLERY_CSS}</style>${theme}</head><body>${toggle}${body}</body></html>`;
}

const out = process.argv.indexOf("--out");
if (out >= 0 && process.argv[out + 1]) {
  writeFileSync(process.argv[out + 1]!, page());
  console.log(`wrote ${process.argv[out + 1]}`);
} else {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: Number(process.env["KIT_PORT"] ?? 1430),
    fetch: () => new Response(page(), { headers: { "content-type": "text/html; charset=utf-8" } }),
  });
  console.log(`UI kit: http://${server.hostname}:${server.port}  (add ?theme=dark)`);
}
