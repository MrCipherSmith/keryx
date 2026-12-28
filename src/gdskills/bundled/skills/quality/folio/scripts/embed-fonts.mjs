#!/usr/bin/env node
// Downloads the woff2 subsets a page needs from Google Fonts and writes them into the page as
// data: URLs, so the page keeps its typefaces with no network. Re-running replaces the block.
//
//   bun embed-fonts.mjs <page.html> "Family:wght@400;700" ["Other Family:ital,wght@0,400;1,400"]
//
// Each argument is one `family=` value of the Google Fonts css2 API. Only family names are sent;
// nothing from the page leaves the machine.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const API = "https://fonts.googleapis.com/css2";
// The API serves woff2 with unicode-range only to a browser it recognises.
const BROWSER = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
const BLOCK = /<style id="folio-fonts">[\s\S]*?<\/style>\n?/;

export function parseFaces(css) {
  return [...css.matchAll(/@font-face\s*{([^}]*)}/g)].map(([, body]) => {
    const get = (name) => new RegExp(`${name}:\\s*([^;]+);`).exec(body)?.[1].trim() ?? "";
    return {
      family: get("font-family").replace(/['"]/g, ""),
      style: get("font-style") || "normal",
      weight: get("font-weight") || "400",
      stretch: get("font-stretch"),
      range: get("unicode-range"),
      url: /url\(([^)]+)\)/.exec(get("src"))?.[1].replace(/['"]/g, "") ?? "",
    };
  });
}

export function inRange(range, code) {
  if (range === "") return true;
  return range.split(",").some((part) => {
    const [from, to] = part.trim().replace(/^U\+/i, "").split("-");
    const low = parseInt(from.replaceAll("?", "0"), 16);
    const high = parseInt(to ?? from.replaceAll("?", "F"), 16);
    return code >= low && code <= high;
  });
}

/** Letters, digits and marks the page can show. Script strings count: they may be rendered. */
export function pageCharacters(html) {
  const text = html.replace(BLOCK, "").replace(/<!--[\s\S]*?-->/g, "").replace(/data:[a-z]+\/[^"')\s]+/gi, "");
  const entities = [...text.matchAll(/&#(x?)([0-9a-f]+);/gi)].map(([, hex, n]) => parseInt(n, hex ? 16 : 10));
  return [...new Set([...[...text].map((c) => c.codePointAt(0)), ...entities])].filter((c) => c > 32);
}

/** Subsets the page uses. A variable file is listed once per weight: merge those into one range. */
export function selectFaces(faces, codes) {
  const merged = new Map();
  for (const face of faces) {
    if (!codes.some((code) => inRange(face.range, code))) continue;
    const key = `${face.url} ${face.style} ${face.range}`;
    const seen = merged.get(key);
    if (seen === undefined) merged.set(key, { ...face });
    else {
      const all = `${seen.weight} ${face.weight}`.split(" ").map(Number);
      seen.weight = `${Math.min(...all)} ${Math.max(...all)}`;
    }
  }
  return [...merged.values()];
}

export function missingLetters(faces, codes) {
  return codes
    .map((code) => String.fromCodePoint(code))
    .filter((char) => /\p{L}/u.test(char) && !faces.some((face) => inRange(face.range, char.codePointAt(0))));
}

export function insertBlock(html, css) {
  const block = `<style id="folio-fonts">\n${css}\n</style>\n`;
  if (BLOCK.test(html)) return html.replace(BLOCK, () => block);
  const at = html.search(/<style|<\/head>/i);
  if (at < 0) throw new Error("the page has no <style> or </head> to put the fonts before");
  return html.slice(0, at) + block + html.slice(at);
}

async function get(url, as) {
  const response = await fetch(url, { headers: { "user-agent": BROWSER } });
  if (!response.ok) throw new Error(`${response.status} for ${url}`);
  return as === "text" ? response.text() : Buffer.from(await response.arrayBuffer());
}

async function main(args) {
  const allowMissing = args.includes("--allow-missing");
  const [page, ...families] = args.filter((arg) => arg !== "--allow-missing");
  if (page === undefined || families.length === 0) {
    console.error('usage: embed-fonts.mjs <page.html> "Family:wght@400;700" [...] [--allow-missing]');
    return 2;
  }
  const html = readFileSync(page, "utf8");
  const codes = pageCharacters(html);
  const rules = [];
  let refused = false;
  let bytes = 0;
  for (const spec of families) {
    const url = `${API}?family=${encodeURIComponent(spec).replaceAll("%20", "+")}&display=block`;
    const faces = parseFaces(await get(url, "text"));
    const missing = missingLetters(faces, codes);
    if (missing.length > 0) {
      console.error(`${spec}: no glyphs for ${missing.length} letters of the page: ${missing.slice(0, 12).join("")}`);
      refused = true;
    }
    for (const face of selectFaces(faces, codes)) {
      const file = await get(face.url, "bytes");
      bytes += file.length;
      rules.push(
        `@font-face{font-family:"${face.family}";font-style:${face.style};font-weight:${face.weight};` +
          (face.stretch ? `font-stretch:${face.stretch};` : "") +
          `font-display:block;src:url(data:font/woff2;base64,${file.toString("base64")}) format("woff2");` +
          (face.range ? `unicode-range:${face.range};` : "") + "}",
      );
    }
  }
  if (refused && !allowMissing) {
    console.error("page not changed. Choose a family that covers the page's script, or pass --allow-missing when this face never sets those letters (a code face, say).");
    return 1;
  }
  writeFileSync(page, insertBlock(html, rules.join("\n")));
  console.log(`embedded ${rules.length} font files, ${Math.round(bytes / 1024)} KB, into ${page}`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(`page not changed: ${error.message}`);
      process.exit(1);
    },
  );
}
