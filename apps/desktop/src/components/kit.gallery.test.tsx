import { beforeAll, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { KitGallery } from "./kit.gallery";

// The UI kit gallery (dev/kit.tsx draws it): its Tabs and Dialog sections are there, and rendering the page
// prints no React warning. The gallery has no DOM; it is rendered to static markup, so nothing here registers one.
//
// The page is rendered once, in beforeAll, and every test reads that one result. React reports most development
// warnings (a list child without a key, a prop it does not know) once per process, so a warning the gallery raises
// is spent on the first render: only the first render can be asked whether it printed one.

const count = (haystack: string, needle: string): number => haystack.split(needle).length - 1;

/** Runs `render` with console.error collected instead of printed, and puts it back whatever happens. */
function withConsoleErrors<T>(render: () => T): { value: T; errors: string[] } {
  const errors: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    errors.push(args.map(String).join(" "));
  };
  try {
    return { value: render(), errors };
  } finally {
    console.error = original;
  }
}

let html = "";
let galleryErrors: string[] = [];
let controlErrors: string[] = [];

beforeAll(() => {
  // The control first: an element with a keyless list, built under the same spy. It is a custom element of its own
  // name so that React's once-per-process memory of that warning cannot already have been spent by another test file.
  controlErrors = withConsoleErrors(() => renderToStaticMarkup(createElement("kit-gallery-control", null, [createElement("i", null, "a"), createElement("i", null, "b")]))).errors;
  const gallery = withConsoleErrors(() => renderToStaticMarkup(createElement(KitGallery)));
  html = gallery.value;
  galleryErrors = gallery.errors;
});

test("AC8: the gallery has a Tabs section whose rows are tab lists, each with one chosen tab but the row that has none chosen", () => {
  expect(html).toContain("<h2>Tabs</h2>");
  expect(html).toContain('role="tablist"');
  expect(html).toContain('aria-selected="true"');
  expect(count(html, 'role="tablist"')).toBeGreaterThan(5);
  // every row has its chosen tab, except the one drawn with value={null}
  expect(count(html, 'aria-selected="true"')).toBe(count(html, 'role="tablist"') - 1);
  // the chosen tab of the "chosen off" row is disabled and still chosen
  expect(/<button[^>]*aria-selected="true"[^>]*disabled=""/.test(html)).toBe(true);
});

test("AC8: the gallery has a Dialog section that draws the default, the danger and warn tones, a long and a short wide, and the full dialog, each in its own kit-stage frame", () => {
  expect(html).toContain("<h2>Dialog</h2>");
  expect(html).toContain('data-size="wide"');
  expect(html).toContain('data-size="full"');
  const frames = Array.from(html.matchAll(/<span class="kit-label">([^<]*)<\/span><div class="kit-stage"><div class="overlay"(?: data-size="(\w+)")?>/g), (match) => [match[1], match[2] ?? "default"]);
  expect(frames).toEqual([
    ["default", "default"],
    ["danger", "default"],
    ["warn", "default"],
    ["wide, long", "wide"],
    ["wide, short", "wide"],
    ["full", "full"],
  ]);
  expect(count(html, 'role="dialog"')).toBe(6);
  expect(count(html, 'aria-modal="true"')).toBe(6);
  // the tones: the dialog that carries one says so in its class, and the other four are the default tone
  expect(count(html, 'class="dialog tone-danger"')).toBe(1);
  expect(count(html, 'class="dialog tone-warn"')).toBe(1);
  expect(count(html, 'class="dialog tone-default"')).toBe(4);
});

test("AC8: rendering the gallery prints no React warning", () => {
  expect(html.length).toBeGreaterThan(0);
  expect(galleryErrors).toEqual([]);
});

test("AC8: the spy that reports no warning does see one: a keyless list rendered through it is reported", () => {
  expect(controlErrors.length).toBeGreaterThan(0);
  expect(controlErrors.join("\n")).toContain("key");
});
