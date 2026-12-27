import { expect, test } from "bun:test";
import { homedir } from "node:os";
import { collapseHome } from "./statusbar";

test("collapseHome collapses a leading $HOME to ~", () => {
  expect(collapseHome(`${homedir()}/goodea/keryx`)).toBe("~/goodea/keryx");
  expect(collapseHome("/etc/hosts")).toBe("/etc/hosts");
});
