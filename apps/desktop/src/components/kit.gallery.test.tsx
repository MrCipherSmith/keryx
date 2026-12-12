import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { KitGallery } from "./kit.gallery";

// The UI kit gallery (dev/kit.tsx draws it): its Tabs and Dialog sections are there, and rendering the page
// prints no React warning. The gallery has no DOM; it is rendered to static markup, so nothing here registers one.

const count = (haystack: string, needle: string): number => haystack.split(needle).length - 1;

/** Renders the whole gallery and returns its markup with everything the render sent to console.error. */
function renderGallery(): { html: string; errors: string[] } {
  const errors: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => {
    errors.push(args.map(String).join(" "));
  };
  try {
    return { html: renderToStaticMarkup(createElement(KitGallery)), errors };
  } finally {
    console.error = original;
  }
}

test("AC8: the gallery has a Tabs section whose rows are tab lists, each with one chosen tab", () => {
  const { html } = renderGallery();
  expect(html).toContain("<h2>Tabs</h2>");
  expect(html).toContain('role="tablist"');
  expect(html).toContain('aria-selected="true"');
  expect(count(html, 'role="tablist"')).toBeGreaterThan(5);
  expect(count(html, 'aria-selected="true"')).toBe(count(html, 'role="tablist"'));
});

test("AC8: the gallery has a Dialog section that draws the default, wide and full dialogs, each in its own kit-stage frame", () => {
  const { html } = renderGallery();
  expect(html).toContain("<h2>Dialog</h2>");
  expect(html).toContain('data-size="wide"');
  expect(html).toContain('data-size="full"');
  const frames = Array.from(html.matchAll(/<div class="kit-stage"><div class="overlay"(?: data-size="(\w+)")?>/g), (match) => match[1] ?? "default");
  expect(frames).toEqual(["default", "wide", "full"]);
  expect(count(html, 'role="dialog"')).toBe(3);
  expect(count(html, 'aria-modal="true"')).toBe(3);
});

test("AC8: rendering the gallery prints no React warning", () => {
  const { html, errors } = renderGallery();
  expect(html.length).toBeGreaterThan(0);
  expect(errors).toEqual([]);
});
