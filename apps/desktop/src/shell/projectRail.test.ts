import { describe, expect, test } from "bun:test";
import type { SessionMark } from "../session/reducer";
import { activeProjectSessions, projectActivity, projectHue, projectInitials, railProjects, RAIL_MAX } from "./projectRail";

function mark(p: Partial<SessionMark>): SessionMark {
  return { busy: false, waiting: false, held: true, lostReason: null, title: null, running: 0, subagents: [], ...p };
}

describe("railProjects", () => {
  test("first use seeds from recents, oldest first, current included", () => {
    expect(railProjects("/a", ["/a", "/b", "/c"], null)).toEqual(["/c", "/b", "/a"]);
  });
  test("a stored list keeps its order; a new project is added at the end", () => {
    expect(railProjects("/b", ["/b", "/a"], ["/a", "/b"])).toEqual(["/a", "/b"]);
    expect(railProjects("/new", ["/new", "/a"], ["/a", "/b"])).toEqual(["/a", "/b", "/new"]);
  });
  test("prunes removed registrations before deciding whether the rail is full", () => {
    const stored = Array.from({ length: RAIL_MAX }, (_, i) => `/p${i}`);
    const removed = stored.at(-1)!;
    expect(railProjects("/new", [], stored, [removed])).toEqual([...stored.slice(0, -1), "/new"]);
  });
  test("keeps at most RAIL_MAX, never dropping the current project", () => {
    const stored = Array.from({ length: RAIL_MAX }, (_, i) => `/p${i}`);
    const list = railProjects("/new", [], stored);
    expect(list.length).toBe(RAIL_MAX);
    expect(list).toContain("/new");
    expect(list).not.toContain("/p0");
  });
});

describe("projectInitials", () => {
  test("two words give two initials, one word its first two letters", () => {
    expect(projectInitials("vantage-frontend")).toBe("VF");
    expect(projectInitials("keryx")).toBe("KE");
    expect(projectInitials("myApp")).toBe("MA");
    expect(projectInitials("___")).toBe("?");
  });
  test("hue is stable and in range", () => {
    expect(projectHue("/x/y")).toBe(projectHue("/x/y"));
    const hue = projectHue("/x/y");
    expect(hue >= 0 && hue < 360 && Number.isInteger(hue)).toBe(true);
  });
});

describe("projectActivity", () => {
  test("a waiting dialog wins over a running turn; nothing live is idle", () => {
    expect(projectActivity({ a: mark({ busy: true }), b: mark({ waiting: true, waitingFor: "question" }) })).toBe("action");
    expect(projectActivity({ a: mark({ busy: true }) })).toBe("busy");
    expect(projectActivity({ a: mark({ running: 2 }) })).toBe("busy");
    expect(projectActivity({ a: mark({}) })).toBe("idle");
    expect(projectActivity({})).toBe("idle");
  });
});

describe("activeProjectSessions", () => {
  test("lists only held sessions with current activity and uses the sidebar's titles", () => {
    const sessions = new Map([
      { sessionId: "wait", cwd: "/work", title: "Stored title" },
      { sessionId: "turn", cwd: "/work", title: " Stored working title " },
      { sessionId: "idle", cwd: "/work", title: "Previous turn" },
    ].map(session => [session.sessionId, session]));
    expect(activeProjectSessions({
      wait: mark({ waiting: true, waitingFor: "question", busy: true, running: 2, title: " Live title " }),
      turn: mark({ busy: true, running: 1 }),
      task: mark({ running: 1 }),
      idle: mark({}),
      stale: mark({ held: false, running: 2 }),
    }, sessions)).toEqual([
      { id: "wait", title: "Live title", status: "question" },
      { id: "turn", title: "Stored working title", status: "working" },
      { id: "task", title: "Untitled session", status: "background" },
    ]);
    expect(activeProjectSessions({ wait: mark({}), turn: mark({}) }, sessions)).toEqual([]);
  });
});
