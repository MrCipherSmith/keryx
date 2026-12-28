import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "bun:test";

/**
 * Token guard: Desktop colours live in styles/tokens.css and styles/themes.css, and everything
 * else uses `var(--role)`. Three checks:
 *  1. no raw colour literal outside the allowlist (a `/* token-ok: <reason> *\/` pragma on the same
 *     line exempts one literal);
 *  2. every `var(--x)` resolves to a token (tokens.css / themes.css), a custom property the same
 *     file defines, or a property the app sets at runtime through a quoted `"--x"` key in a .ts/.tsx file;
 *  3. the light and dark token sets in tokens.css define the same custom-property keys.
 */

const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");
const STYLES = "styles";

/** Files that legitimately hold raw colours, each with the reason. Paths are relative to src. */
const ALLOWLIST: Record<string, string> = {
  "styles/tokens.css": "the token definitions themselves",
  "styles/themes.css": "palette overrides that define the tokens per theme",
  "lib/prefs.ts": "palette data: swatch colours shown in the Appearance picker",
  "panels/TermView.tsx": "terminal theme: xterm needs concrete colours, fallbacks mirror the --term-* tokens",
  "panels/StreamView.tsx": "terminal theme: xterm needs concrete colours, fallbacks mirror the --term-* tokens",
};

/** Directories that hold test support rather than shipped code (fixtures quote issue numbers like "#506"). */
const SKIPPED_DIRS = new Set(["test"]);

const COLOUR_LITERAL = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b|\b(?:rgba?|hsla?|oklch)\(/g;
const VAR_USE = /var\(\s*(--[A-Za-z0-9_-]+)/g;
const CUSTOM_PROPERTY_DEFINITION = /(--[A-Za-z0-9_-]+)\s*:/g;
const QUOTED_PROPERTY = /["'`](--[A-Za-z0-9_-]+)["'`]/g;
const PRAGMA = /token-ok:/;

function listSources(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRS.has(entry.name) || dir !== SRC) listSources(full, out);
    } else if (/\.(css|ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

/** Blanks comments with spaces (newlines kept so line numbers hold); strings are left intact. */
export function stripComments(source: string, isCss: boolean): string {
  let out = "";
  let i = 0;
  let quote: string | null = null;
  const blank = (text: string) => text.replace(/[^\n]/g, " ");
  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];
    if (quote) {
      out += ch;
      if (ch === "\\" && !isCss) {
        out += next ?? "";
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      const end = source.indexOf("*/", i + 2);
      const stop = end === -1 ? source.length : end + 2;
      out += blank(source.slice(i, stop));
      i = stop;
      continue;
    }
    if (!isCss && ch === "/" && next === "/") {
      const end = source.indexOf("\n", i);
      const stop = end === -1 ? source.length : end;
      out += blank(source.slice(i, stop));
      i = stop;
      continue;
    }
    if (ch === '"' || ch === "'" || (!isCss && ch === "`")) quote = ch;
    out += ch;
    i++;
  }
  return out;
}

type Source = { rel: string; raw: string; code: string };

function loadSources(): Source[] {
  return listSources(SRC).map((file) => {
    const raw = readFileSync(file, "utf8");
    return { rel: relative(SRC, file).split("\\").join("/"), raw, code: stripComments(raw, file.endsWith(".css")) };
  });
}

/** `file:line  literal` for every colour literal that is neither allowlisted nor pragma-exempt. */
export function findColourLiterals(sources: Source[], allowlist: Record<string, string> = ALLOWLIST): string[] {
  const found: string[] = [];
  for (const { rel, raw, code } of sources) {
    if (rel in allowlist) continue;
    const rawLines = raw.split("\n");
    code.split("\n").forEach((line, index) => {
      if (PRAGMA.test(rawLines[index] ?? "")) return;
      for (const match of line.matchAll(COLOUR_LITERAL)) found.push(`${rel}:${index + 1}  ${match[0]}`);
    });
  }
  return found;
}

function definedTokens(sources: Source[]): Set<string> {
  const defined = new Set<string>();
  for (const { rel, code } of sources) {
    if (rel !== `${STYLES}/tokens.css` && rel !== `${STYLES}/themes.css`) continue;
    for (const match of code.matchAll(CUSTOM_PROPERTY_DEFINITION)) defined.add(match[1]!);
  }
  return defined;
}

function runtimeProperties(sources: Source[]): Set<string> {
  const set = new Set<string>();
  for (const { rel, code } of sources) {
    if (rel.endsWith(".css")) continue;
    for (const match of code.matchAll(QUOTED_PROPERTY)) set.add(match[1]!);
  }
  return set;
}

/** `file:line  --x` for every used var(--x) that nothing defines. */
export function findUndefinedVars(sources: Source[]): string[] {
  const global = definedTokens(sources);
  const runtime = runtimeProperties(sources);
  const found: string[] = [];
  for (const { rel, code } of sources) {
    const local = new Set([...code.matchAll(CUSTOM_PROPERTY_DEFINITION)].map((m) => m[1]));
    code.split("\n").forEach((line, index) => {
      for (const match of line.matchAll(VAR_USE)) {
        const name = match[1];
        if (!global.has(name!) && !local.has(name!) && !runtime.has(name!)) found.push(`${rel}:${index + 1}  ${name}`);
      }
    });
  }
  return found;
}

/** Brace-balanced top-level rules of a stylesheet: [prelude, body]. */
function rules(css: string): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  let depth = 0;
  let start = 0;
  let bodyStart = 0;
  let prelude = "";
  for (let i = 0; i < css.length; i++) {
    if (css[i] === "{") {
      if (depth === 0) {
        prelude = css.slice(start, i).trim();
        bodyStart = i + 1;
      }
      depth++;
    } else if (css[i] === "}") {
      depth--;
      if (depth === 0) {
        out.push([prelude, css.slice(bodyStart, i)]);
        start = i + 1;
      }
    }
  }
  return out;
}

function declarations(body: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const match of body.matchAll(/(--[A-Za-z0-9_-]+)\s*:\s*([^;]+);/g)) map.set(match[1]!, match[2]!.trim());
  return map;
}

export type TokenSets = { light: Map<string, string>; darkMedia: Map<string, string>; darkAttr: Map<string, string> };

export function readTokenSets(tokensCss: string): TokenSets {
  const top = rules(stripComments(tokensCss, true));
  const light = top.find(([prelude]) => prelude === ":root");
  const media = top.find(([prelude]) => prelude.startsWith("@media") && prelude.includes("prefers-color-scheme: dark"));
  const attr = top.find(([prelude]) => prelude === ':root[data-theme="dark"]');
  if (!light || !media || !attr) throw new Error("tokens.css must hold a :root block, a prefers-color-scheme dark block and a [data-theme=dark] block");
  const inner = rules(media[1]).find(([prelude]) => prelude.startsWith(":root"));
  if (!inner) throw new Error("the prefers-color-scheme dark block holds no :root rule");
  return { light: declarations(light[1]), darkMedia: declarations(inner[1]), darkAttr: declarations(attr[1]) };
}

/** Differences between the light and dark token sets, empty when they agree. */
export function tokenSetDrift({ light, darkMedia, darkAttr }: TokenSets): string[] {
  const problems: string[] = [];
  const keys = (m: Map<string, string>) => new Set(m.keys());
  const colourLike = (value: string) => new RegExp(COLOUR_LITERAL.source).test(value);
  for (const key of darkMedia.keys()) if (!darkAttr.has(key)) problems.push(`${key} is in the media dark block but not in [data-theme=dark]`);
  for (const key of darkAttr.keys()) if (!darkMedia.has(key)) problems.push(`${key} is in [data-theme=dark] but not in the media dark block`);
  for (const key of keys(darkAttr)) if (!light.has(key)) problems.push(`${key} is defined for dark but not for light`);
  for (const [key, value] of light) if (colourLike(value) && !darkAttr.has(key)) problems.push(`${key} is a light colour with no dark value`);
  return problems;
}

const sources = loadSources();

describe("Desktop colour tokens", () => {
  test("no raw colour literal outside the allowlist", () => {
    expect(findColourLiterals(sources)).toEqual([]);
  });

  test("every allowlisted file exists and has a reason", () => {
    const rels = new Set(sources.map((s) => s.rel));
    for (const [file, reason] of Object.entries(ALLOWLIST)) {
      expect(rels.has(file)).toBe(true);
      expect(reason.length).toBeGreaterThan(0);
    }
  });

  test("every used var(--x) is defined", () => {
    expect(findUndefinedVars(sources)).toEqual([]);
  });

  test("code text follows the user's code font: no bare monospace family outside tokens.css", () => {
    const bare = sources
      .filter((s) => s.rel.endsWith(".css") && s.rel !== `${STYLES}/tokens.css`)
      .flatMap((s) => s.code.split("\n").flatMap((line, i) => (/font-family:[^;}]*\bmonospace\b/.test(line) ? [`${s.rel}:${i + 1}`] : [])));
    expect(bare).toEqual([]);
  });

  test("a child criterion status paints ok and warn with their own tokens", () => {
    const css = sources.find((s) => s.rel === "session/ChildPanel.css");
    if (css === undefined) throw new Error("session/ChildPanel.css was not found among the scanned sources");
    expect(css.code).toMatch(/\.child-criterion-status\.tone-ok\s*\{\s*color:\s*var\(--ok\)/);
    expect(css.code).toMatch(/\.child-criterion-status\.tone-warn\s*\{\s*color:\s*var\(--warn\)/);
  });

  test("the scanner skips the test-support directory at the source root, and only there", () => {
    expect(existsSync(join(SRC, "test"))).toBe(true);
    expect(sources.some((s) => s.rel.startsWith("test/"))).toBe(false);
  });

  test("light and dark token sets define the same keys", () => {
    const tokens = sources.find((s) => s.rel === `${STYLES}/tokens.css`);
    if (tokens === undefined) throw new Error(`${STYLES}/tokens.css was not found among the scanned sources`);
    expect(tokenSetDrift(readTokenSets(tokens.raw))).toEqual([]);
  });
});

describe("Desktop text contrast", () => {
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const contrast = (a: string, b: string) => {
    const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
    return (hi + 0.05) / (lo + 0.05);
  };
  const sheet = (rel: string) => sources.find((s) => s.rel === rel)!.code;

  test("the quietest text of every light palette reads at 4.5:1 on every background it sits on", () => {
    const palettes = [
      ...rules(sheet("styles/tokens.css")).filter(([prelude]) => prelude === ":root"),
      ...rules(sheet("styles/themes.css")).filter(([prelude]) => prelude.includes('[data-theme="light"]')),
    ];
    expect(palettes.length).toBeGreaterThan(3);
    const low = palettes.flatMap(([prelude, body]) => {
      const tokens = declarations(body);
      return ["--bg-canvas", "--bg-surface", "--bg-sunken", "--bg-selected"].flatMap((bg) => {
        const ratio = contrast(tokens.get("--fg-subtle")!, tokens.get(bg)!);
        return ratio < 4.5 ? [`${prelude} ${bg} ${ratio.toFixed(2)}`] : [];
      });
    });
    expect(low).toEqual([]);
  });
});

describe("the scanner itself", () => {
  const file = (rel: string, raw: string): Source => ({ rel, raw, code: stripComments(raw, rel.endsWith(".css")) });

  test("reports each literal kind with file:line", () => {
    const css = file("a.css", ".a { color: #123456; }\n.b { color: rgba(0,0,0,.5); background: hsl(1 2% 3%); }\n.c { color: oklch(1 0 0); border-color: #fff; }");
    expect(findColourLiterals([css])).toEqual([
      "a.css:1  #123456",
      "a.css:2  rgba(",
      "a.css:2  hsl(",
      "a.css:3  oklch(",
      "a.css:3  #fff",
    ]);
  });

  test("reports eight-digit hex literals whole", () => {
    expect(findColourLiterals([file("a.css", ".a { color: #11223344; }")])).toEqual(["a.css:1  #11223344"]);
  });

  test("ignores comments, honours the pragma and the allowlist", () => {
    const css = file("a.css", "/* #123456 */\n.a { color: #123456; /* token-ok: test */ }\n");
    const ts = file("b.ts", "// rgb(1,2,3)\nconst x = `rgb(1,2,3)`; // token-ok: test\nconst y = \"//not-a-comment #abc\";\n");
    expect(findColourLiterals([css, ts])).toEqual(["b.ts:3  #abc"]);
    expect(findColourLiterals([file("c.css", ".a{color:#123456}")], { "c.css": "reason" })).toEqual([]);
  });

  test("flags a var that nothing defines and accepts local and runtime ones", () => {
    const tokens = file("styles/tokens.css", ":root { --fg: #000; }");
    const css = file("a.css", ".a { --local: 1; color: var(--fg); margin: var(--local); width: var(--missing); height: var(--runtime, 1px); }");
    const tsx = file("b.tsx", "const s = { \"--runtime\": 1 };");
    expect(findUndefinedVars([tokens, css, tsx])).toEqual(["a.css:1  --missing"]);
  });

  test("reports light and dark key drift", () => {
    const css = ":root { --a: #111; --b: #222; --size: 4px; }\n@media (prefers-color-scheme: dark) { :root:not([data-theme=\"light\"]) { --a: #eee; } }\n:root[data-theme=\"dark\"] { --a: #eee; --c: #fff; }";
    expect(tokenSetDrift(readTokenSets(css))).toEqual([
      "--c is in [data-theme=dark] but not in the media dark block",
      "--c is defined for dark but not for light",
      "--b is a light colour with no dark value",
    ]);
  });

  test("reports a key that only the media dark block holds", () => {
    const css = ":root { --a: #111; --m: #222; }\n@media (prefers-color-scheme: dark) { :root:not([data-theme=\"light\"]) { --a: #eee; --m: #ddd; } }\n:root[data-theme=\"dark\"] { --a: #eee; }";
    expect(tokenSetDrift(readTokenSets(css))).toEqual([
      "--m is in the media dark block but not in [data-theme=dark]",
      "--m is a light colour with no dark value",
    ]);
  });
});
