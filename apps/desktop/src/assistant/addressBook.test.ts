import { expect, test } from "bun:test";
import type { PendingView } from "../platform/assistant";
import { buildMentionGroups, parseAddressBook, type AddressBookView } from "./addressBook";

const BOOK: AddressBookView = {
  enabled: true,
  projects: [
    { handle: "alpha", name: "alpha", path: "/dev/alpha" },
    { handle: "one/app", name: "app", path: "/dev/one/app", worktree: true },
    { handle: "old", name: "Old thing", path: "/dev/old", stale: true },
  ],
  sessions: [
    { sessionId: "sess-alpha-1234", project: "/dev/alpha/", source: "claude" },
    { sessionId: "sess-unknown", project: "/dev/nowhere", source: "claude" },
  ],
};
const REQUEST: PendingView = { id: "r1", sessionId: "sess-alpha-1234", project: "/dev/alpha", class: "permission", kind: "tool", tool: "Bash", raisedAt: "", status: "waiting", summary: "Run the tests", requestKind: "permission" };

test("parseAddressBook: a disabled or malformed answer is read as nothing to show", () => {
  expect(parseAddressBook({ enabled: false, projects: [{ handle: "x", path: "/x" }], sessions: [] })).toEqual({ enabled: false, projects: [], sessions: [] });
  expect(parseAddressBook(null)).toBeNull();
  expect(parseAddressBook("nope")).toBeNull();
  expect(parseAddressBook({ enabled: true })).toEqual({ enabled: true, projects: [], sessions: [] });
});

test("parseAddressBook: entries that lack a handle, path or id are dropped; flags are kept", () => {
  const book = parseAddressBook({
    enabled: true,
    projects: [{ handle: "a", name: "A", path: "/a", stale: true }, { handle: "", path: "/b" }, { path: "/c" }, 7],
    sessions: [{ sessionId: "s", project: "/a", source: "claude" }, { sessionId: "", project: "/a" }, { project: "/a" }],
  });
  expect(book?.projects).toEqual([{ handle: "a", name: "A", path: "/a", stale: true }]);
  expect(book?.sessions).toEqual([{ sessionId: "s", project: "/a", source: "claude" }]);
});

test("buildMentionGroups: the sections come in order, and an empty one is left out", () => {
  const groups = buildMentionGroups({ book: BOOK, pending: [REQUEST] }, "");
  expect(groups.map((g) => g.title)).toEqual(["Projects", "Waiting on you", "Running"]);
  expect(groups[0]?.items.map((i) => i.label)).toEqual(["@alpha", "@one/app", "@old"]);
  expect(buildMentionGroups({ book: BOOK, pending: [] }, "").map((g) => g.title)).toEqual(["Projects", "Running"]);
  expect(buildMentionGroups({ book: { enabled: true, projects: [], sessions: [] }, pending: [] }, "")).toEqual([]);
  expect(buildMentionGroups({ book: { ...BOOK, enabled: false }, pending: [REQUEST] }, "")).toEqual([]);
});

test("buildMentionGroups: the text after @ matches a project's handle or name", () => {
  const titles = (q: string) => buildMentionGroups({ book: BOOK, pending: [] }, q)[0]?.items.map((i) => (i.mentionKind === "project" ? i.handle : ""));
  expect(titles("al")).toEqual(["alpha"]);
  expect(titles("OLD")).toEqual(["old"]);
  expect(titles("thing")).toEqual(["old"]);
  expect(titles("one/")).toEqual(["one/app"]);
  expect(titles("zzz")).toBeUndefined();
});

test("buildMentionGroups: a running session shows its project's handle; one with no handle in the book is left out", () => {
  const running = buildMentionGroups({ book: BOOK, pending: [] }, "").find((g) => g.title === "Running");
  expect(running?.items).toHaveLength(1);
  expect(running?.items[0]).toMatchObject({ mentionKind: "session", handle: "alpha", label: "@alpha" });
});

test("buildMentionGroups: a request shows what it asks and its project's handle, and matches by them", () => {
  const [group] = buildMentionGroups({ book: { ...BOOK, projects: [], sessions: [] }, pending: [] }, "");
  expect(group).toBeUndefined();
  const groups = buildMentionGroups({ book: BOOK, pending: [REQUEST] }, "tests");
  expect(groups.map((g) => g.title)).toEqual(["Waiting on you"]);
  expect(groups[0]?.items[0]).toMatchObject({ mentionKind: "request", requestId: "r1", label: "Run the tests", detail: "Permission · @alpha" });
});

test("buildMentionGroups: a section shows at most eight rows", () => {
  const projects = Array.from({ length: 20 }, (_, i) => ({ handle: `p${i}`, name: `p${i}`, path: `/dev/p${i}` }));
  expect(buildMentionGroups({ book: { enabled: true, projects, sessions: [] }, pending: [] }, "")[0]?.items).toHaveLength(8);
});

test("buildMentionGroups: projects of the same name show their paths; any other shows its folder once", () => {
  const projects = [
    { handle: "one/app", name: "app", path: "/dev/one/app" },
    { handle: "two/app", name: "app", path: "/dev/two/app", worktree: true as const },
    { handle: "goodea/keryx", name: "keryx", path: "/dev/keryx" },
    { handle: "beta", name: "Beta app", path: "/dev/beta", stale: true as const },
  ];
  const [group] = buildMentionGroups({ book: { enabled: true, projects, sessions: [] }, pending: [] }, "");
  expect(group?.items.map((i) => i.detail)).toEqual(["/dev/one/app", "worktree · /dev/two/app", "keryx", "Beta app · beta · not answering"]);
});
