import { describe, expect, test } from "bun:test";
import { renderWorkInspector, workSidebarSnapshot } from "./sidebar-work";
import { buildSidebarCards } from "./sidebar-cards";
import { SubagentSessionStore } from "./subagent-session";
import { BackgroundJobStore } from "./background-job-session";
import { ExternalRunStore } from "./external-session";

/** The two renderables the embedded inspectors need, as a plain tree. */
class Node {
  content: string;
  children: Node[] = [];
  constructor(_renderer: unknown, readonly opts: { id: string; content?: string; onMouseDown?: () => void }) {
    this.content = opts.content ?? "";
  }
  add(child: Node): void { this.children.push(child); }
  getChildren(): Node[] { return this.children; }
  remove(child: Node): void { this.children = this.children.filter((entry) => entry !== child); }
  destroy(): void {}
}

const otui = { BoxRenderable: Node, TextRenderable: Node } as unknown as Parameters<typeof renderWorkInspector>[0];
const chrome = { renderer: { requestRender() {} } } as unknown as Parameters<typeof renderWorkInspector>[1];

test("Work counts active and successful workers separately, without parsing rendered text", () => {
  const snapshot = workSidebarSnapshot([
    { id: "a", label: "Running", status: "running" },
    { id: "b", label: "Queued", status: "queued" },
    { id: "c", label: "Done", status: "done" },
    { id: "d", label: "Failed", status: "failed" },
  ], [
    { jobId: "j1", command: "build", status: "running" },
    { jobId: "j2", command: "test", status: "completed" },
    { jobId: "j3", command: "lint", status: "killed" },
  ]);
  expect(snapshot.sections?.subagents).toBe("Subagents 1/1 · 1 queued · 1 failed");
  expect(snapshot.sections?.jobs).toBe("Jobs 1/1 · 1 failed");
  expect(snapshot.items?.subagents?.map((item) => item.id)).toEqual(["a", "b", "c", "d"]);
  expect(snapshot.items?.jobs?.map((item) => item.id)).toEqual(["j1", "j2", "j3"]);
  const work = buildSidebarCards(snapshot).find((card) => card.id === "work")!;
  expect(work.lines(32, "default").some((line) => line.includes("Subagents 1/1"))).toBe(true);
  expect(work.lines(32, "default").some((line) => line.includes("Jobs 1/1"))).toBe(true);
});

test("empty Work snapshot suppresses worker counters; terminal failures never count as done", () => {
  expect(workSidebarSnapshot([], []).sections).toEqual({});
  expect(workSidebarSnapshot([{ id: "f", label: "bad", status: "failed" }], []).sections?.subagents)
    .toBe("Subagents 0/0 · 1 failed");
});


test("embedded subagent inspector updates live and unsubscribes exactly once", () => {
  const agents = new SubagentSessionStore();
  const jobs = new BackgroundJobStore();
  agents.apply({ kind: "upsert", id: "a", label: "Agent A", status: "running", task: "Review" });
  const body = new Node({}, { id: "body" });
  const dispose = renderWorkInspector(
    otui, chrome, body, "subagents", "a", { agents, jobs, registry: { kill: async () => ({ ok: true }) } },
  );
  const content = body.children[1]!;
  const work = content.children[0]!;
  agents.apply({ kind: "log", id: "a", entry: { kind: "tool", text: "fresh-update" } });
  expect(work.content).toContain("fresh-update");
  const previous = work.content;
  dispose();
  dispose();
  agents.apply({ kind: "log", id: "a", entry: { kind: "tool", text: "after-close" } });
  expect(work.content).toBe(previous);
});

describe("an external agent's run in the Work card", () => {
  function open(kill: (id: string) => { ok: true } | { ok: false; reason: string }) {
    const agents = new SubagentSessionStore();
    // `spawn_subagent` and `/delegate` list the run among the subagents under the same id.
    agents.apply({ kind: "upsert", id: "ext:1", label: "Codex", status: "running", task: "Review" });
    const store = new ExternalRunStore();
    store.start("ext:1", { agentId: "codex-cli", agentLabel: "Codex" });
    const body = new Node({}, { id: "body" });
    renderWorkInspector(otui, chrome, body, "subagents", "ext:1", {
      agents, jobs: new BackgroundJobStore(), registry: { kill: async () => ({ ok: true }) }, external: { store, kill },
    });
    const find = (id: string): Node | undefined => body.children.flatMap((child) => child.children).find((node) => node.opts.id === id);
    return { store, body, find };
  }

  test("opens the external inspector, with its live transcript and warnings", () => {
    const { store, body, find } = open(() => ({ ok: true }));
    expect(body.children[0]?.children.map((tab) => tab.content.trim())).toEqual(["[ Work ]", "[ Meta ]", "[ Command ]"]);
    store.event("ext:1", { kind: "tool_call", name: "command_execution", detail: "bun test" });
    store.warn("ext:1", "No progress: nothing for 5 minutes");
    expect(find("external-inspector-work")?.content).toContain("bun test");
    expect(find("external-inspector-warnings")?.content).toBe("⚠ No progress: nothing for 5 minutes");
  });

  test("Stop kills the run once and goes away when it ends", () => {
    const killed: string[] = [];
    const { store, find } = open((id) => { killed.push(id); return { ok: true }; });
    const stop = find("external-inspector-stop")!;
    expect(stop.content).toBe("[ Stop ]");
    stop.opts.onMouseDown?.();
    stop.opts.onMouseDown?.();
    expect(killed).toEqual(["ext:1"]);
    expect(stop.content).toBe("Stopping…");
    store.finish("ext:1", { status: "Timeout" });
    expect(stop.content).toBe("");
  });

  test("a run with no process to stop says why", () => {
    const { find } = open(() => ({ ok: false, reason: "no live process" }));
    const stop = find("external-inspector-stop")!;
    stop.opts.onMouseDown?.();
    expect(stop.content).toBe("Not stopped: no live process");
  });
});

test("Work job rows carry the status, the whole command, a short tab label and exit code plus run time", () => {
  const command = `brew install openjdk@25 && JAVA_HOME="$(brew --prefix openjdk@25)/libexec" &&\n  java -version`;
  const snapshot = workSidebarSnapshot([], [
    { jobId: "j1", command, status: "failed", startedAt: "2026-11-17T09:00:00.000Z", endedAt: "2026-11-17T09:01:05.000Z", exitCode: 1 },
    { jobId: "j2", command: "sleep 100", status: "running", startedAt: "2026-11-17T09:00:00.000Z" },
  ]);
  const [failed, running] = snapshot.items?.jobs ?? [];
  expect(failed?.status).toBe("failed");
  expect(failed?.title).toBe(command);
  expect(failed?.label.length).toBeLessThanOrEqual(28);
  expect(failed?.label.endsWith("…")).toBe(true);
  expect(failed?.label).not.toContain("\n");
  expect(failed?.meta).toContain("exit 1");
  // A running job has nothing final to report yet.
  expect(running?.meta).toBeUndefined();
  expect(running?.label).toBe("sleep 100");
});
