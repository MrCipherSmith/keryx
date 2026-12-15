import { describe, expect, test } from "bun:test";
import { classesNamedIn, classOrder, draftOf, levelsFor, rightsDocument, withLevel } from "./rightsDraft";

const loaded = {
  default: "suggest-only",
  classes: { "project-write": "answer", publish: "never" },
  projects: { "/work/app": { "project-shell": "never" } },
  revision: 4,
  breaker: { consecutive: 3, flood: 20 },
};

describe("draftOf", () => {
  test("keeps the default, the class levels and the project overrides of a loaded file", () => {
    expect(draftOf(loaded)).toEqual({
      default: "suggest-only",
      classes: { "project-write": "answer", publish: "never" },
      projects: { "/work/app": { "project-shell": "never" } },
    });
  });

  test("an absent file is suggest-only everywhere", () => {
    expect(draftOf(null)).toEqual({ default: "suggest-only", classes: {}, projects: {} });
  });
});

describe("rightsDocument", () => {
  test("writes version 1 first, keeps keys Desktop does not edit and drops the old revision", () => {
    const doc = JSON.parse(rightsDocument(draftOf(loaded), loaded)) as Record<string, unknown>;
    expect(Object.keys(doc)[0]).toBe("version");
    expect(doc).toEqual({
      version: 1,
      breaker: { consecutive: 3, flood: 20 },
      default: "suggest-only",
      classes: { "project-write": "answer", publish: "never" },
      projects: { "/work/app": { "project-shell": "never" } },
    });
  });

  test("a project left with no overrides is not written", () => {
    const cleared = withLevel(draftOf(loaded), "/work/app", "project-shell", "");
    expect(JSON.parse(rightsDocument(cleared, loaded)).projects).toEqual({});
  });
});

describe("withLevel", () => {
  test("sets and clears a class level for all projects without touching the input", () => {
    const draft = draftOf(loaded);
    const next = withLevel(draft, "", "project-shell", "never");
    expect(next.classes["project-shell"]).toBe("never");
    expect(draft.classes["project-shell"]).toBeUndefined();
    expect(withLevel(next, "", "project-shell", "").classes["project-shell"]).toBeUndefined();
  });

  test("sets a project override and adds the project when it is new", () => {
    const next = withLevel(draftOf(null), "/work/new", "read-only-tool", "answer");
    expect(next.projects).toEqual({ "/work/new": { "read-only-tool": "answer" } });
  });
});

describe("levelsFor", () => {
  test("a floor class never offers answer", () => {
    expect(levelsFor("publish", ["publish"])).toEqual(["never", "suggest-only"]);
    expect(levelsFor("project-write", ["publish"])).toEqual(["never", "suggest-only", "answer"]);
  });
});

describe("classOrder", () => {
  test("lists the known classes in table order, then a class only the file or the floor names", () => {
    const order = classOrder(withLevel(draftOf(null), "", "future-class", "never"), ["publish", "floor-only"]);
    expect(order.slice(0, 3)).toEqual(["read-only-tool", "project-write", "project-shell"]);
    expect(order.slice(-2)).toEqual(["floor-only", "future-class"]);
  });
});

describe("classesNamedIn", () => {
  const classes = ["project-write", "project-shell", "publish", "unknown"];

  test("finds a class named by a CLI refusal, by key path or in quotes", () => {
    expect(classesNamedIn('Rights not saved: classes.project-shell is a floor class and cannot be set to "answer". Nothing was written.', classes))
      .toEqual(["project-shell"]);
    expect(classesNamedIn('projects["/w"].publish must be "never", "suggest-only" or "answer"', classes)).toEqual(["publish"]);
    expect(classesNamedIn('class "unknown" is a floor class', classes)).toEqual(["unknown"]);
  });

  test("does not take a plain word for a class name", () => {
    expect(classesNamedIn('classes: unknown request class "other"', classes)).toEqual([]);
    expect(classesNamedIn("classes.project-writer is wrong", classes)).toEqual([]);
  });
});
