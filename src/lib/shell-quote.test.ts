import { expect, test } from "bun:test";
import { printedPath } from "./shell-quote";

test("a path is printed absolute, and relative only when the terminal escape would change it", () => {
  expect(printedPath("/work/acme/src", "/work/acme/.metaproject/r1")).toBe("/work/acme/.metaproject/r1");
  expect(printedPath("/work/acme", "r1")).toBe("/work/acme/r1");
  expect(printedPath("/work/a\ufe0f/src", "/work/a\ufe0f/r1")).toBe("../r1");
  expect(printedPath("/work/a\ufe0f/r1", "/work/a\ufe0f/r1")).toBe("../r1");
});
