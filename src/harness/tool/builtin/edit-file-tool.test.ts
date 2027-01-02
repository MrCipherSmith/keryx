import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { runAgentTurn, type AgentIO } from "../../../commands/agent";
import { callRound, makeDeps, okReply, scriptedProvider, type Script } from "../../../commands/agent.test-helpers";
import type { NormalizedMessage } from "../../provider/types";
import { applyPatchTool } from "./apply-patch-tool";
import { withEditFileTool } from "./edit-file-tool";
import { builtinReadOnlyTools } from "./interactive-tools";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "keryx-edit-file-"));
  await writeFile(path.join(root, "a.txt"), "one\ntwo\nthree\n");
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

const edit = (id: string, args: Record<string, unknown>): Script => callRound(id, "edit_file", JSON.stringify(args));
const read = (name: string): Promise<string> => readFile(path.join(root, name), "utf8");

async function run(scripts: Script[], approve: boolean | null = true, io: Partial<AgentIO> = {}) {
  const { provider, requests } = scriptedProvider([...scripts, okReply]);
  const asked: { name: string; input: string; credentials: boolean }[] = [];
  const results: string[] = [];
  const history: NormalizedMessage[] = [];
  await runAgentTurn(
    {
      write: () => {},
      permissionMode: () => "ask",
      ...(approve === null ? {} : {
        requestApproval: async (name, input, meta) => {
          asked.push({ name, input, credentials: meta?.credentials === true });
          return { approved: approve, fingerprint: meta?.fingerprint ?? "" };
        },
      }),
      onToolResult: (_n, r) => results.push(r.output),
      ...io,
    },
    makeDeps(provider, { tools: [...builtinReadOnlyTools(root), applyPatchTool(root)] }),
    history,
    "Change the file",
  );
  return { requests, asked, results, history };
}

test("the edit is approved as the patch it makes, and the model's own call stays in the history", async () => {
  const r = await run([edit("e", { path: "a.txt", old_string: "two", new_string: "TWO" })]);
  expect(await read("a.txt")).toBe("one\nTWO\nthree\n");
  expect(r.asked).toHaveLength(1);
  expect(r.asked[0]!.name).toBe("apply_patch");
  expect(JSON.parse(r.asked[0]!.input).patch).toContain("-two\n+TWO\n");
  expect(r.history.flatMap((m) => m.toolCalls ?? []).map((c) => c.name)).toEqual(["edit_file"]);
});

test("nothing is written without an approval, with a refusal, or in read-only mode", async () => {
  const call = [edit("e", { path: "a.txt", old_string: "two", new_string: "TWO" })];
  await run(call, false);
  await run(call, null);
  await run(call, true, { permissionMode: () => "trust", readOnly: () => true });
  expect(await read("a.txt")).toBe("one\ntwo\nthree\n");
});

test("a credentials file escalates as it does for apply_patch", async () => {
  await writeFile(path.join(root, ".env"), "A=1\n");
  const byPatch = await run([callRound("p", "apply_patch", JSON.stringify({ patch: "--- a/.env\n+++ b/.env\n@@ -1 +1 @@\n-A=1\n+A=2\n" }))], false);
  const byEdit = await run([edit("e", { path: ".env", old_string: "A=1", new_string: "A=2" })], false);
  expect(byEdit.asked.map((a) => a.credentials)).toEqual(byPatch.asked.map((a) => a.credentials));
});

test("a path outside the project is refused before its content is read or a person is asked", async () => {
  const outside = await mkdtemp(path.join(tmpdir(), "keryx-edit-outside-"));
  await writeFile(path.join(outside, "s.txt"), "secret\n");
  await symlink(outside, path.join(root, "link"));
  const r = await run([
    edit("e1", { path: path.join(outside, "s.txt"), old_string: "nope", new_string: "x" }),
    edit("e2", { path: "link/s.txt", old_string: "secret", new_string: "x" }),
  ]);
  expect(r.asked).toHaveLength(0);
  for (const out of r.results) expect(out).toContain("escapes the project root");
  expect(await readFile(path.join(outside, "s.txt"), "utf8")).toBe("secret\n");
  await rm(outside, { recursive: true, force: true });
});

test("through a link inside the project the card names the file that changes", async () => {
  await mkdir(path.join(root, "real"));
  await writeFile(path.join(root, "real", "b.txt"), "x\n");
  await symlink(path.join(root, "real"), path.join(root, "alias"));
  const r = await run([edit("e", { path: "alias/b.txt", old_string: "x", new_string: "y" })]);
  expect(JSON.parse(r.asked[0]!.input).patch).toContain("+++ b/real/b.txt");
  expect(await read("real/b.txt")).toBe("y\n");
});

test("two edits in one reply: the second sees the first", async () => {
  const both: Script = [
    { kind: "tool_call_start", toolCallId: "1", toolName: "edit_file" },
    { kind: "tool_call_end", toolCallId: "1", input: JSON.stringify({ path: "a.txt", old_string: "two", new_string: "2" }) },
    { kind: "tool_call_start", toolCallId: "2", toolName: "edit_file" },
    { kind: "tool_call_end", toolCallId: "2", input: JSON.stringify({ path: "a.txt", old_string: "2\nthree", new_string: "2\n3" }) },
    { kind: "model_end" },
  ];
  await run([both]);
  expect(await read("a.txt")).toBe("one\n2\n3\n");
});

test("a file is created with an empty old_string, and a wrong edit says what to do", async () => {
  const r = await run([
    edit("e1", { path: "src/new.txt", old_string: "", new_string: "hello" }),
    edit("e2", { path: "a.txt", old_string: "four", new_string: "4" }),
    edit("e3", { path: "nope.txt", old_string: "a", new_string: "b" }),
    edit("e4", { path: "a.txt" }),
  ]);
  expect(await read("src/new.txt")).toBe("hello");
  expect(r.results[1]).toContain("old_string is not in the file");
  expect(r.results[2]).toContain("there is no file nope.txt");
  expect(r.results[3]).toContain("invalid input for edit_file");
  expect(r.asked).toHaveLength(1);
});

test("a patch with wrong line counts applies, and a patch that creates an existing file says so", async () => {
  const patch = (text: string, id: string): Script => callRound(id, "apply_patch", JSON.stringify({ patch: text }));
  const r = await run([
    patch("--- a/a.txt\n+++ b/a.txt\n@@ -1,6 +1,8 @@\n one\n-two\n+TWO\n three\n", "p1"),
    patch("--- /dev/null\n+++ b/a.txt\n@@ -0,0 +1 @@\n+x\n", "p2"),
    patch("--- a/a.txt\n+++ b/a.txt\n@@ -1 +1 @@\n-nine\n+9\n", "p3"),
  ]);
  expect(await read("a.txt")).toBe("one\nTWO\nthree\n");
  expect(r.results[1]).toContain("a.txt already exists");
  expect(r.results[2]).toContain("do not match the file");
});

test("edit_file follows apply_patch: no apply_patch, no edit_file, and it never writes by itself", async () => {
  const names = (tools: Parameters<typeof withEditFileTool>[0]): string[] => withEditFileTool(tools).map((t) => t.definition.name);
  expect(names(builtinReadOnlyTools(root))).not.toContain("edit_file");
  const tools = withEditFileTool([applyPatchTool(root)]);
  expect(tools.map((t) => t.definition.name)).toEqual(["apply_patch", "edit_file"]);
  expect(withEditFileTool(tools)).toHaveLength(2);
  const direct = await tools[1]!.invoke({ path: "a.txt", old_string: "two", new_string: "x" });
  expect(direct.isError).toBe(true);
  expect(await read("a.txt")).toBe("one\ntwo\nthree\n");
});
