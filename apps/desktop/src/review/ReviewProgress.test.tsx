import { expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ReviewProgress } from "./ReviewProgress";

test("a running review reports an unknown assignment total without a fabricated percentage", () => {
  const html = renderToStaticMarkup(createElement(ReviewProgress, { state: "running" }));
  expect(html).toContain("Assignment totals pending");
  expect(html).not.toContain("progressbar");
});
