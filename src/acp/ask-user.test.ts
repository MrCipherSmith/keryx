// Flow 562: the journal arm's preselection reaches the Desktop through `_meta.keryx.preselected`, as the arm set it.
import { expect, test } from "bun:test";
import type { AskUserRequest } from "../harness/tool/builtin/ask-user-tool";
import { askUserParams } from "./ask-user";

const OPTIONS = [
  { id: "a", label: "Alpha", description: "the safe one", recommended: true },
  { id: "b", label: "Beta", description: "the quick one" },
];

function keryxMeta(request: AskUserRequest): Record<string, unknown> {
  const keryx = askUserParams("s1", request)._meta?.["keryx"];
  return typeof keryx === "object" && keryx !== null ? (keryx as Record<string, unknown>) : {};
}

test("an option the journal arm preselected is named in _meta.keryx.preselected", () => {
  const meta = keryxMeta({ question: "Pick", options: OPTIONS.map((o) => ({ ...o, preselected: o.id === "a" })) });
  expect(meta["preselected"]).toBe("Alpha");
  expect(meta["recommended"]).toBe("Alpha");
});

test("a recommendation the arm did not preselect, or no journal flag at all, sends no preselected label", () => {
  expect(keryxMeta({ question: "Pick", options: OPTIONS.map((o) => ({ ...o, preselected: false })) })).not.toHaveProperty("preselected");
  const unjournaled = keryxMeta({ question: "Pick", options: OPTIONS });
  expect(unjournaled).not.toHaveProperty("preselected");
  expect(unjournaled["recommended"]).toBe("Alpha");
});
