import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { registerProject } from "../lib/project-registry";
import {
  addressBookEnabled,
  addressBookPath,
  addressBookSettingsPath,
  assignHandles,
  discoverAddressBook,
  isHandle,
  loadAddressBookSettings,
  readAddressBook,
  readStoredDesktopProjects,
  refreshAddressBook,
  slugHandle,
  addressBookDue,
  startAddressBookRefresher,
  storeDesktopProjects,
  type AddressBook,
  type FolderProbe,
} from "./address-book";
import { ensureAssistantDir } from "./paths";

let base: string;
let configDir: string;

beforeEach(() => {
  base = realpathSync(mkdtempSync(path.join(tmpdir(), "keryx-address-book-")));
  configDir = path.join(base, "config");
  mkdirSync(configDir, { recursive: true });
});

afterEach(() => {
  rmSync(base, { recursive: true, force: true });
});

/** A keryx project at `relative` under the temp folder. */
function project(relative: string, options: { worktree?: boolean } = {}): string {
  const folder = path.join(base, relative);
  mkdirSync(path.join(folder, ".metaproject"), { recursive: true });
  writeFileSync(path.join(folder, ".metaproject", "index.md"), "# Metaproject Index\n");
  if (options.worktree === true) writeFileSync(path.join(folder, ".git"), "gitdir: /elsewhere\n");
  return folder;
}

function folder(relative: string): string {
  const at = path.join(base, relative);
  mkdirSync(at, { recursive: true });
  return at;
}

function settings(body: unknown): void {
  ensureAssistantDir(configDir);
  writeFileSync(addressBookSettingsPath(configDir), typeof body === "string" ? body : JSON.stringify(body));
}

const noSessions = { sessionProjects: () => [] };

describe("flag", () => {
  test("is on only for exactly 1", () => {
    expect(addressBookEnabled({})).toBe(true);
    expect(addressBookEnabled({ KERYX_ASSISTANT_ADDRESS_BOOK: "0" })).toBe(false);
    expect(addressBookEnabled({ KERYX_ASSISTANT_ADDRESS_BOOK: "1" })).toBe(true);
  });
});

describe("handles", () => {
  test("a name becomes a lowercase slug", () => {
    expect(slugHandle("Keryx")).toBe("keryx");
    expect(slugHandle("  My Project  ")).toBe("my-project");
    expect(slugHandle("vfe_core.v2")).toBe("vfe_core.v2");
    expect(slugHandle("--Ünïcode!--")).toBe("unicode");
    expect(slugHandle("…")).toBe("project");
    expect(isHandle("goodea/keryx")).toBe(true);
    expect(isHandle("Keryx")).toBe(false);
    expect(isHandle("a//b")).toBe(false);
  });

  test("unique names keep the bare handle", () => {
    const { handles } = assignHandles([
      { name: "keryx", path: "/a/keryx" },
      { name: "vfe", path: "/a/vfe" },
    ]);
    expect(handles).toEqual(["keryx", "vfe"]);
  });

  test("a clash qualifies every member with its parent, and none keeps the bare handle", () => {
    const { handles } = assignHandles([
      { name: "keryx", path: "/Users/me/goodea/keryx" },
      { name: "keryx", path: "/Users/me/keryx-wt/keryx" },
      { name: "vfe", path: "/Users/me/vfe" },
    ]);
    expect(handles).toEqual(["goodea/keryx", "keryx-wt/keryx", "vfe"]);
  });

  test("a clash on the parent too goes one folder deeper", () => {
    const { handles } = assignHandles([
      { name: "app", path: "/w/one/src/app" },
      { name: "app", path: "/w/two/src/app" },
    ]);
    expect(handles).toEqual(["one/src/app", "two/src/app"]);
  });

  test("an alias wins, and a derived handle never takes an alias's handle", () => {
    const { handles, aliased } = assignHandles(
      [
        { name: "keryx", path: "/Users/me/goodea/keryx" },
        { name: "keryx", path: "/Users/me/keryx-wt/keryx" },
        { name: "main", path: "/x/main" },
      ],
      { keryx: "/Users/me/goodea/keryx", main: "/elsewhere" },
    );
    expect(handles).toEqual(["keryx", "keryx-wt/keryx", "x/main"]);
    expect([...aliased]).toEqual([0]);
  });
});

describe("settings file", () => {
  test("absent means no roots and no aliases", () => {
    expect(loadAddressBookSettings(configDir)).toEqual({ settings: { roots: [], aliases: {} }, warnings: [] });
  });

  test("bad entries are warnings, good ones are kept", () => {
    settings({ roots: ["/ok", "relative"], aliases: { good: "/p", Bad: "/q", other: "rel" }, extra: 1 });
    const loaded = loadAddressBookSettings(configDir);
    expect(loaded.settings).toEqual({ roots: ["/ok"], aliases: { good: "/p" } });
    expect(loaded.warnings.length).toBe(4);
  });

  test("a file that is not JSON is a warning", () => {
    settings("{not json");
    expect(loadAddressBookSettings(configDir).warnings[0]).toContain("not valid JSON");
  });
});

describe("Desktop's stored list", () => {
  test("round-trips, and a refused file is a warning", () => {
    storeDesktopProjects(configDir, [{ path: "/a/b", name: "B" }]);
    expect(readStoredDesktopProjects(configDir).projects).toEqual([{ path: "/a/b", name: "B" }]);
    writeFileSync(path.join(configDir, "assistant", "desktop-projects.json"), "[");
    expect(readStoredDesktopProjects(configDir).warning).toContain("not valid JSON");
  });
});

describe("discovery", () => {
  test("lists registry, Desktop and session projects that hold .metaproject/index.md, and skips the rest", async () => {
    const registered = project("work/keryx");
    registerProject(registered, { dir: configDir, displayName: "Keryx" });
    const fromDesktop = project("work/vfe");
    const plain = folder("work/notes");
    const fromSessions = project("other/tool");
    storeDesktopProjects(configDir, [
      { path: fromDesktop, name: "VFE app" },
      { path: plain },
      { path: registered },
      { path: path.join(base, "gone") },
    ]);
    const book = await discoverAddressBook({ dir: configDir, seams: { sessionProjects: () => [fromSessions, registered] } });
    expect(book.projects.map((entry) => [entry.handle, entry.path, entry.sources])).toEqual([
      ["keryx", registered, ["registry", "desktop", "sessions"]],
      ["tool", fromSessions, ["sessions"]],
      ["vfe-app", fromDesktop, ["desktop"]],
    ]);
    expect(book.skipped).toBe(2);
    expect(book.schemaVersion).toBe(1);
  });

  test("a folder named two ways is one entry", async () => {
    const real = project("real/proj");
    const link = path.join(base, "link");
    symlinkSync(path.join(base, "real"), link);
    storeDesktopProjects(configDir, [{ path: real }, { path: path.join(link, "proj") }]);
    const book = await discoverAddressBook({ dir: configDir, seams: noSessions });
    expect(book.projects.length).toBe(1);
    expect(book.projects[0]?.sources).toEqual(["desktop"]);
  });

  test("worktrees come after main checkouts and are marked", async () => {
    const main = project("z/main-checkout");
    const tree = project("a/feature-tree", { worktree: true });
    storeDesktopProjects(configDir, [{ path: tree }, { path: main }]);
    const book = await discoverAddressBook({ dir: configDir, seams: noSessions });
    expect(book.projects.map((entry) => [entry.handle, entry.worktree === true])).toEqual([
      ["main-checkout", false],
      ["feature-tree", true],
    ]);
  });

  test("clashing names get qualified handles; an alias in projects.json pins one", async () => {
    const one = project("goodea/keryx");
    const two = project("keryx-wt/keryx");
    storeDesktopProjects(configDir, [{ path: one }, { path: two }]);
    let book = await discoverAddressBook({ dir: configDir, seams: noSessions });
    expect(book.projects.map((entry) => entry.handle).sort()).toEqual(["goodea/keryx", "keryx-wt/keryx"]);
    settings({ aliases: { keryx: one, ghost: path.join(base, "nowhere") } });
    book = await discoverAddressBook({ dir: configDir, seams: noSessions });
    expect(book.projects.map((entry) => [entry.handle, entry.alias === true]).sort()).toEqual([
      ["keryx", true],
      ["keryx-wt/keryx", false],
    ]);
    expect(book.warnings.some((warning) => warning.includes("alias ghost"))).toBe(true);
  });

  test("configured roots are searched two levels deep, skipping dot-folders and node_modules", async () => {
    project("root/top");
    project("root/group/inner");
    project("root/group/inner/too-deep");
    project("root/.hidden/x");
    project("root/node_modules/pkg");
    settings({ roots: [path.join(base, "root")] });
    const book = await discoverAddressBook({ dir: configDir, seams: noSessions });
    expect(book.projects.map((entry) => [entry.handle, entry.sources])).toEqual([
      ["inner", ["root"]],
      ["top", ["root"]],
    ]);
  });

  test("a folder that does not answer keeps its last entry, marked stale; an unknown one is skipped", async () => {
    const slow = project("slow/proj");
    const fresh = project("fresh/proj2");
    storeDesktopProjects(configDir, [{ path: slow }, { path: fresh }]);
    const previous: AddressBook = {
      schemaVersion: 1,
      refreshedAt: "2026-12-20T00:00:00.000Z",
      projects: [{ handle: "proj", name: "proj", path: slow, sources: ["desktop"] }],
      skipped: 0,
      warnings: [],
    };
    const never = new Promise<FolderProbe>(() => undefined);
    const probe = (at: string): Promise<FolderProbe> => (at === slow || at === fresh ? never : Promise.resolve({ indexed: true, worktree: false }));
    const book = await discoverAddressBook({ dir: configDir, previous, seams: { ...noSessions, probe, probeTimeoutMs: 20 } });
    expect(book.projects).toEqual([{ handle: "proj", name: "proj", path: slow, sources: ["desktop"], stale: true }]);
    expect(book.skipped).toBe(1);
    expect(book.warnings.some((warning) => warning.includes("did not answer"))).toBe(true);
  });

  test("a hanging folder is probed once across refreshes", async () => {
    const slow = project("slow/proj");
    storeDesktopProjects(configDir, [{ path: slow }]);
    let calls = 0;
    const probe = (): Promise<FolderProbe> => {
      calls += 1;
      return new Promise<FolderProbe>(() => undefined);
    };
    await discoverAddressBook({ dir: configDir, seams: { ...noSessions, probe, probeTimeoutMs: 10 } });
    await discoverAddressBook({ dir: configDir, seams: { ...noSessions, probe, probeTimeoutMs: 10 } });
    expect(calls).toBe(1);
  });
});

describe("stored book", () => {
  test("refresh writes it and read returns it", async () => {
    project("p/alpha");
    storeDesktopProjects(configDir, [{ path: path.join(base, "p/alpha") }]);
    expect(readAddressBook(configDir)).toMatchObject({ ok: false, reason: "absent" });
    const book = await refreshAddressBook({ dir: configDir, seams: noSessions });
    const read = readAddressBook(configDir);
    expect(read.ok && read.book).toEqual(book);
  });

  test("a corrupt or foreign file is refused with a reason", () => {
    ensureAssistantDir(configDir);
    writeFileSync(addressBookPath(configDir), "{");
    expect(readAddressBook(configDir)).toMatchObject({ ok: false, reason: "invalid" });
    writeFileSync(addressBookPath(configDir), JSON.stringify({ schemaVersion: 2 }));
    expect(readAddressBook(configDir)).toMatchObject({ ok: false, reason: "invalid" });
  });
});

describe("refresher", () => {
  test("refreshes at start and again when a source file changes", async () => {
    const first = project("r/first");
    storeDesktopProjects(configDir, [{ path: first }]);
    const refresher = startAddressBookRefresher({ dir: configDir, seams: noSessions, checkMs: 10 });
    const storedHandles = () => {
      const read = readAddressBook(configDir);
      return read.ok ? read.book.projects.map((entry) => entry.handle) : undefined;
    };
    try {
      await refresher.refresh();
      expect(storedHandles()).toEqual(["first"]);
      const second = project("r/second");
      storeDesktopProjects(configDir, [{ path: first }, { path: second }]);
      const deadline = Date.now() + 2_000;
      while (Date.now() < deadline && storedHandles()?.length !== 2) await Bun.sleep(10);
      expect(storedHandles()).toEqual(["first", "second"]);
      const stored = readAddressBook(configDir);
      expect(stored.ok && stored.book.projects.length).toBe(2);
    } finally {
      await refresher.stop();
    }
  });
});

describe("addressBookDue", () => {
  test("due when a source file changed after it was written, when two daemon refreshes were missed, or when its time is unreadable", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "keryx-ab-due-"));
    try {
      const at = (refreshedAt: string) => ({ schemaVersion: 1 as const, refreshedAt, projects: [], skipped: 0, warnings: [] });
      const now = Date.now();
      const minutesAgo = (minutes: number) => at(new Date(now - minutes * 60_000).toISOString());
      expect(await addressBookDue(minutesAgo(9), dir, now)).toBe(false);
      expect(await addressBookDue(minutesAgo(10), dir, now)).toBe(true);
      expect(await addressBookDue(at("soon"), dir, now)).toBe(true);
      storeDesktopProjects(dir, [{ path: "/a/b", name: "B" }]);
      expect(await addressBookDue(minutesAgo(1), dir, now)).toBe(true);
      expect(await addressBookDue(at(new Date(now + 60_000).toISOString()), dir, now)).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
