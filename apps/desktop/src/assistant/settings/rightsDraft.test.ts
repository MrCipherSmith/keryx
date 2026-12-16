import { describe, expect, test } from "bun:test";
import { FLOOR_CLASSES as CORE_FLOOR_CLASSES, REQUEST_CLASSES as CORE_REQUEST_CLASSES } from "../../../../../src/assistant/types";
import { classesNamedIn, classOrder, draftOf, draftsEqual, FLOOR_CLASSES, levelsFor, rebaseDraft, REQUEST_CLASSES, rightsDocument, withLevel, type RightsDraft } from "./rightsDraft";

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

// Review r2 F-049: after a changed-elsewhere refusal the operator's edits stay, on top of what is saved now.
describe("rebaseDraft", () => {
  const before: RightsDraft = { default: "suggest-only", classes: { "project-write": "never", publish: "never" }, projects: { "/a": { "project-shell": "never" }, "/b": { publish: "never" } } };
  const after: RightsDraft = { default: "never", classes: { "project-write": "suggest-only", "read-only-tool": "answer" }, projects: { "/a": { "project-shell": "never", "read-only-tool": "never" } } };

  test("untouched values take what is saved now; the operator's edits stay", () => {
    let draft = withLevel(before, "", "project-write", "answer");
    draft = withLevel(draft, "/a", "project-shell", "suggest-only");
    expect(rebaseDraft(draft, before, after)).toEqual({
      default: "never",
      classes: { "project-write": "answer", "read-only-tool": "answer" },
      projects: { "/a": { "project-shell": "suggest-only", "read-only-tool": "never" } },
    });
  });

  test("a level the operator cleared, a default they changed and a project they added or removed stay as they left them", () => {
    let draft: RightsDraft = { ...withLevel(before, "", "publish", ""), default: "never" };
    draft = withLevel(draft, "/new", "read-only-tool", "never");
    const { "/a": _gone, ...projects } = draft.projects;
    draft = { ...draft, projects };
    const rebased = rebaseDraft(draft, before, { ...after, default: "suggest-only", classes: { ...after.classes, publish: "never" } });
    expect(rebased.default).toBe("never");
    expect(rebased.classes.publish).toBeUndefined();
    expect(rebased.projects).toEqual({ "/new": { "read-only-tool": "never" } });
  });

  test("an empty project the operator just added stays in the draft", () => {
    const draft: RightsDraft = { ...before, projects: { ...before.projects, "/c": {} } };
    expect(rebaseDraft(draft, before, after).projects["/c"]).toEqual({});
  });

  test("leaves its inputs as they were", () => {
    const draft = withLevel(before, "", "project-write", "answer");
    const copies = JSON.stringify([draft, before, after]);
    rebaseDraft(draft, before, after);
    expect(JSON.stringify([draft, before, after])).toBe(copies);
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

// Review r1 F-048: Desktop keeps copies of keryx's class lists; nothing else says when they drift apart.
describe("the class lists Desktop copies from keryx", () => {
  test("REQUEST_CLASSES is keryx's list, in the same order", () => {
    expect([...REQUEST_CLASSES]).toEqual([...CORE_REQUEST_CLASSES]);
  });

  test("FLOOR_CLASSES is keryx's floor", () => {
    expect([...FLOOR_CLASSES]).toEqual([...CORE_FLOOR_CLASSES]);
  });
});

// Review r1 F-073: a draft that only differs in key order or by an empty project is not a change.
describe("draftsEqual", () => {
  const base: RightsDraft = { default: "suggest-only", classes: { publish: "never", "project-write": "answer" }, projects: { "/a": { publish: "never", "project-shell": "never" } } };

  test("ignores key order and a project with no overrides", () => {
    const reordered: RightsDraft = { default: "suggest-only", classes: { "project-write": "answer", publish: "never" }, projects: { "/empty": {}, "/a": { "project-shell": "never", publish: "never" } } };
    expect(draftsEqual(base, reordered)).toBe(true);
  });

  test("sees a changed default, level, added override or removed project", () => {
    expect(draftsEqual(base, { ...base, default: "never" })).toBe(false);
    expect(draftsEqual(base, withLevel(base, "", "publish", "suggest-only"))).toBe(false);
    expect(draftsEqual(base, withLevel(base, "/b", "publish", "never"))).toBe(false);
    expect(draftsEqual(base, { ...base, projects: {} })).toBe(false);
  });
});
