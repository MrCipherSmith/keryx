import { afterAll, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const SCRIPTS = path.join(import.meta.dir, "bundled", "skills", "quality", "folio", "scripts");
const check = await import(path.join(SCRIPTS, "check-folio.mjs"));
const fonts = await import(path.join(SCRIPTS, "embed-fonts.mjs"));
const BASE_CSS = readFileSync(path.join(SCRIPTS, "..", "references", "base.css"), "utf8");

const work = mkdtempSync(path.join(tmpdir(), "keryx-folio-test-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

function page(body: string, css = "", script = ""): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>T</title>
<style>${BASE_CSS}${css}</style></head><body>${body}${script ? `<script>${script}</script>` : ""}</body></html>`;
}

describe("check-folio: what the source alone shows", () => {
  test("a page on base.css has no errors", () => {
    expect(check.checkSource(page("<h1>Hello</h1>"))).toEqual({ errors: [], looks: [] });
  });

  test.each([
    ["a stylesheet link", page('<link rel="stylesheet" href="https://cdn.example/x.css">'), "https://cdn.example/x.css"],
    ["a remote image", page('<img alt="" src="pic.png">'), "pic.png"],
    ["a url() in CSS", page("", "body{background:url(https://x.example/a.png)}"), "https://x.example/a.png"],
    ["a script file", page('<script src="app.js"></script>'), "app.js"],
    ["browser storage", page("", "", "localStorage.setItem('a', 1)"), "localStorage"],
    ["a fetch", page("", "", "fetch('/x')"), "fetch("],
    ["a dialog", page("", "", "alert('x')"), "alert("],
    ["an iframe", page("<iframe></iframe>"), "iframes"],
    ["a removed focus ring", page("", "").replace(/:focus-visible[^}]*}/, "a{outline:none}"), "focus-visible"],
    ["motion for everybody", page("", "a{transition:color .2s}"), "prefers-reduced-motion"],
  ])("%s is an error", (_name, html, part) => {
    expect(check.checkSource(html).errors.join("\n")).toContain(part);
  });

  test("data: URLs, #anchors and words in the text are not errors", () => {
    const html = page('<a href="#x">fetch (the dog)</a><img alt="" src="data:image/png;base64,iVBORw0KGgo="><p>localStorage explained</p>', "", "const model = { confirm() {} }; model.confirm();");
    expect(check.checkSource(html).errors).toEqual([]);
  });

  test("a file over 8 MiB is an error", () => {
    expect(check.checkSource(page(""), 9 * 1024 * 1024).errors[0]).toContain("the limit is 8");
  });

  test("a bare width rule, which also decides the paper layout, is worth a look", () => {
    expect(check.checkSource(page("", "@media (max-width:700px){p{margin:0}}")).looks[0]).toContain("A4");
    expect(check.checkSource(page("", "@media screen and (max-width:700px){p{margin:0}}@media print,(min-width:701px){p{margin:0}}")).looks).toEqual([]);
  });

  test("a link whose address the reader cannot see is worth a look", () => {
    expect(check.checkSource(page('<a href="https://keryx.example/a">docs</a>')).looks[0]).toContain("keryx.example");
    expect(check.checkSource(page('<a href="https://keryx.example/a">keryx.example/a</a>')).looks).toEqual([]);
  });
});

describe("embed-fonts", () => {
  const css = `/* cyrillic */
@font-face { font-family: 'X Sans'; font-style: normal; font-weight: 400; src: url(https://f.example/c.woff2) format('woff2'); unicode-range: U+0301, U+0400-045F; }
/* latin */
@font-face { font-family: 'X Sans'; font-style: normal; font-weight: 400; src: url(https://f.example/l.woff2) format('woff2'); unicode-range: U+0000-00FF; }
@font-face { font-family: 'X Sans'; font-style: normal; font-weight: 700; src: url(https://f.example/l.woff2) format('woff2'); unicode-range: U+0000-00FF; }`;
  const faces = fonts.parseFaces(css);
  const codes = (text: string) => fonts.pageCharacters(text);

  test("keeps only the subsets the page uses, and one copy of a variable file", () => {
    const latin = fonts.selectFaces(faces, codes("abc"));
    expect(latin.map((face: { url: string; weight: string }) => [face.url, face.weight])).toEqual([["https://f.example/l.woff2", "400 700"]]);
    expect(fonts.selectFaces(faces, codes("abc где"))).toHaveLength(2);
  });

  test("names the letters a family does not have", () => {
    expect(fonts.missingLetters(faces, codes("abc где"))).toEqual([]);
    expect(fonts.missingLetters(faces, codes("abc 語"))).toEqual(["語"]);
  });

  test("a second run replaces the block, and its base64 is not read as page text", () => {
    const once = fonts.insertBlock(page("<p>hi</p>"), "@font-face{src:url(data:font/woff2;base64,QQ==)}");
    const twice = fonts.insertBlock(once, "/* second */");
    expect(twice.match(/id="folio-fonts"/g)).toHaveLength(1);
    expect(twice).toContain("/* second */");
    expect(twice).not.toContain("QQ==");
    expect(codes(fonts.insertBlock("<head></head>", "語"))).toEqual(codes("<head></head>"));
  });
});

// Needs a real browser. CI images without one still run everything above.
describe.skipIf(check.findChrome() === null)("check-folio: the render", () => {
  async function run(name: string, html: string): Promise<{ code: number; out: string; dir: string }> {
    const file = path.join(work, `${name}.html`);
    const dir = path.join(work, name);
    writeFileSync(file, html);
    const proc = Bun.spawn([process.execPath, path.join(SCRIPTS, "check-folio.mjs"), file, "--out", dir], { stdout: "pipe", stderr: "pipe" });
    const out = (await new Response(proc.stdout).text()) + (await new Response(proc.stderr).text());
    return { code: await proc.exited, out, dir };
  }

  test("a good page passes and leaves screenshots and a PDF", async () => {
    const { code, out, dir } = await run("good", page("<h1>Hello</h1><p>Text</p>"));
    expect(out).toContain("no errors");
    expect(code).toBe(0);
    for (const file of ["360-light.png", "360-dark.png", "1280-light.png", "1280-dark.png", "folio.pdf"]) expect(existsSync(path.join(dir, file))).toBe(true);
  }, 60_000);

  test("reports what only a render shows", async () => {
    const { code, out } = await run("bad", page(
      '<div id="wide" style="width:500px">wide</div><p id="pale" style="color:#bbb;background:#fff">pale</p>' +
        '<p style="position:absolute;top:200px;margin:0">one label</p><p style="position:absolute;top:202px;margin:0">two label</p>' +
        '<p class="tab">behind a tab</p>',
      ".tab{display:none}",
      "document.cookie; undefinedThing()",
    ));
    expect(code).toBe(1);
    expect(out).toContain("360px light: the page scrolls sideways");
    expect(out).toContain("low contrast p#pale");
    expect(out).toContain('texts overlap: "one label" and "two label"');
    expect(out).toContain('not in the PDF: p "behind a tab"');
    expect(out).toMatch(/script error: .*(cookie|undefinedThing)/);
  }, 60_000);
});
