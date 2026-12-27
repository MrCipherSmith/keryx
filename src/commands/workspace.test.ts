import { expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { SAFE_BUN_SPAWN_ARGS } from "../lib/safe-exec";
import type { WorkspaceManifest } from "../sac/workspace-service";
import { confirmTokenPath } from "../sac/review-confirm-token";
import { createSession, persistHistory } from "../session/index";
import { queuePreservedWrapUp } from "../session/preservation";
import { buildToolRegistry } from "../mcp/tools";

/**
 * Every test here drives the real CLI through `Bun.spawn`, which pays
 * a full runtime startup per call. Bun's default 5s is not a budget
 * for that: four of these failed together whenever the suite ran
 * slow, always at exactly 5000ms and never with an assertion.
 *
 * Found while certifying a release on this suite's verdict. A flake
 * in the gate teaches the reader to re-run instead of to look, which
 * is worse than a slow test.
 */
const CLI_SPAWN_TIMEOUT_MS = 30_000;


const cli = path.join(import.meta.dir, "..", "cli.ts");
async function invoke(cwd: string, args: string[], dataDir?: string) {
  const child = Bun.spawn([process.execPath, ...SAFE_BUN_SPAWN_ARGS, cli, "workspace", ...args], {
    cwd, stdout: "pipe", stderr: "pipe",
    ...(dataDir ? { env: { ...process.env, KERYX_DATA_DIR: dataDir } } : {}),
  });
  return { exitCode: await child.exited, stdout: await new Response(child.stdout).text(), stderr: await new Response(child.stderr).text() };
}

test("workspace overview --explain keeps JSON on stdout and FWK labels on stderr", async () => {
  const cwd = await realpath(await mkdtemp(path.join(tmpdir(), "keryx-workspace-explain-")));
  await mkdir(path.join(cwd, "src"));
  await writeFile(path.join(cwd, "src", "a.ts"), "export {};\n");
  const created = await invoke(cwd, ["create", "--title", "Explain workspace", "--component", "./src/a.ts"]);
  expect(created.exitCode).toBe(0);
  const manifest = JSON.parse(created.stdout) as { id: string };
  const overview = await invoke(cwd, ["overview", manifest.id, "--explain"]);
  expect(overview.exitCode).toBe(0);
  expect(JSON.parse(overview.stdout)).toHaveProperty("manifest");
  expect(overview.stderr).toContain("SAC explain (FWK — Facts / Work / Know-how)");
  expect(overview.stderr).toContain("Know-how");
  expect(overview.stderr).toContain("graph nodes/edges (navigation only)");
}, CLI_SPAWN_TIMEOUT_MS);

test("workspace CLI exposes only offline create/list/show/add-resource and guarded read operations", async () => {
  const cwd = await realpath(await mkdtemp(path.join(tmpdir(), "keryx-workspace-cli-"))); await mkdir(path.join(cwd, "src")); await writeFile(path.join(cwd, "src", "a.ts"), "export {};\n");
  const created = await invoke(cwd, ["create", "--title", "CLI workspace", "--component", "./src/a.ts"]);
  expect(created.exitCode).toBe(0); const manifest = JSON.parse(created.stdout) as { id: string };
  expect((await invoke(cwd, ["list"])).stdout).toContain(manifest.id);
  expect((await invoke(cwd, ["show", manifest.id])).stdout).toContain("CLI workspace");
  const unknownActor = await invoke(cwd, ["create", "--title", "No actor flag", "--actor", "user:other"]);
  expect(unknownActor.exitCode).toBe(1);
  expect((await invoke(cwd, ["add-resource", manifest.id, "--kind", "component", "--uri", "../escape"])).exitCode).toBe(1);
}, CLI_SPAWN_TIMEOUT_MS);

// --- WSL-1..4 CLI subcommands (`archive`, `remove-resource`, `rename`,
// `list --include-archived`) do not exist yet — see
// docs/requirements/sac-workspace-lifecycle/specification.md. These tests are
// expected to fail red (unknown workspace command / unknown option) until
// task-implementer wires the new CLI subcommands into src/commands/workspace.ts.

test("workspace archive marks the workspace archived and hides it from list unless --include-archived is passed", async () => {
  const cwd = await realpath(await mkdtemp(path.join(tmpdir(), "keryx-workspace-archive-cli-")));
  const created = await invoke(cwd, ["create", "--title", "Archive Me"]);
  expect(created.exitCode).toBe(0); const manifest = JSON.parse(created.stdout) as { id: string };
  const archived = await invoke(cwd, ["archive", manifest.id]);
  expect(archived.exitCode).toBe(0);
  expect(JSON.parse(archived.stdout)).toMatchObject({ id: manifest.id, status: "archived" });
  const defaultList = await invoke(cwd, ["list"]);
  expect(defaultList.stdout).not.toContain(manifest.id);
  const withArchived = await invoke(cwd, ["list", "--include-archived"]);
  expect(withArchived.stdout).toContain(manifest.id);
}, CLI_SPAWN_TIMEOUT_MS);

test("workspace list --include-archived=<value> parses the `=` spelling the same as every other option in this file, and refuses an unrecognized value instead of silently hiding archived workspaces", async () => {
  const cwd = await realpath(await mkdtemp(path.join(tmpdir(), "keryx-workspace-includearchived-cli-")));
  const created = await invoke(cwd, ["create", "--title", "Include Archived Me"]);
  expect(created.exitCode).toBe(0); const manifest = JSON.parse(created.stdout) as { id: string };
  expect((await invoke(cwd, ["archive", manifest.id])).exitCode).toBe(0);

  const bare = await invoke(cwd, ["list", "--include-archived"]);
  expect(bare.exitCode).toBe(0); expect(bare.stdout).toContain(manifest.id);

  const equalsTrue = await invoke(cwd, ["list", "--include-archived=true"]);
  expect(equalsTrue.exitCode).toBe(0); expect(equalsTrue.stdout).toContain(manifest.id);

  const equalsFalse = await invoke(cwd, ["list", "--include-archived=false"]);
  expect(equalsFalse.exitCode).toBe(0); expect(equalsFalse.stdout).not.toContain(manifest.id);

  const noFlag = await invoke(cwd, ["list"]);
  expect(noFlag.exitCode).toBe(0); expect(noFlag.stdout).not.toContain(manifest.id);

  const unrecognized = await invoke(cwd, ["list", "--include-archived=maybe"]);
  expect(unrecognized.exitCode).toBe(1);
  expect(unrecognized.stderr).toContain("--include-archived");
}, CLI_SPAWN_TIMEOUT_MS);

test("workspace remove-resource removes a resource by uri and rejects a uri that was never added", async () => {
  const cwd = await realpath(await mkdtemp(path.join(tmpdir(), "keryx-workspace-removeresource-cli-"))); await mkdir(path.join(cwd, "src")); await writeFile(path.join(cwd, "src", "a.ts"), "export {};\n");
  const created = await invoke(cwd, ["create", "--title", "Remove Resource Me", "--component", "./src/a.ts"]);
  expect(created.exitCode).toBe(0); const manifest = JSON.parse(created.stdout) as { id: string };
  const removed = await invoke(cwd, ["remove-resource", manifest.id, "--uri", "./src/a.ts"]);
  expect(removed.exitCode).toBe(0);
  const removedManifest = JSON.parse(removed.stdout) as { resources: unknown[] };
  expect(removedManifest.resources).toEqual([]);
  const missing = await invoke(cwd, ["remove-resource", manifest.id, "--uri", "./src/missing.ts"]);
  expect(missing.exitCode).toBe(1);
}, CLI_SPAWN_TIMEOUT_MS);

test("workspace rename updates the title and it is visible via a subsequent show", async () => {
  const cwd = await realpath(await mkdtemp(path.join(tmpdir(), "keryx-workspace-rename-cli-")));
  const created = await invoke(cwd, ["create", "--title", "Original CLI Title"]);
  expect(created.exitCode).toBe(0); const manifest = JSON.parse(created.stdout) as { id: string };
  const renamed = await invoke(cwd, ["rename", manifest.id, "--title", "New CLI Title"]);
  expect(renamed.exitCode).toBe(0);
  expect(JSON.parse(renamed.stdout)).toMatchObject({ id: manifest.id, title: "New CLI Title" });
  const shown = await invoke(cwd, ["show", manifest.id]);
  expect(shown.stdout).toContain("New CLI Title");
  expect(shown.stdout).not.toContain("Original CLI Title");
}, CLI_SPAWN_TIMEOUT_MS);

test("workspace CLI ships no member-management or delete subcommand (AC-7, AC-8)", async () => {
  const cwd = await realpath(await mkdtemp(path.join(tmpdir(), "keryx-workspace-nongoal-cli-")));
  const created = await invoke(cwd, ["create", "--title", "Non-goal Check"]);
  expect(created.exitCode).toBe(0); const manifest = JSON.parse(created.stdout) as { id: string };
  expect((await invoke(cwd, ["add-member", manifest.id, "--subject", "user:other", "--role", "editor"])).exitCode).toBe(1);
  expect((await invoke(cwd, ["remove-member", manifest.id, "--subject", "user:other"])).exitCode).toBe(1);
  expect((await invoke(cwd, ["delete", manifest.id])).exitCode).toBe(1);
}, CLI_SPAWN_TIMEOUT_MS);

test("F-001 fix: workspace list-proposals denies access for actor with no role in that workspace", async () => {
  const cwd = await realpath(await mkdtemp(path.join(tmpdir(), "keryx-workspace-listproposals-norole-")));
  const created = await invoke(cwd, ["create", "--title", "List Proposals Test"]);
  expect(created.exitCode).toBe(0);
  const manifest = JSON.parse(created.stdout) as WorkspaceManifest;

  // Manually remove the local actor from the workspace manifest to simulate
  // "no role" — the actor created it but is no longer in the members list.
  const workspaceDir = path.join(cwd, ".metaproject", "workspaces", manifest.id);
  const manifestPath = path.join(workspaceDir, "workspace.json");
  const manifestContent = await Bun.file(manifestPath).text();
  const currentManifest = JSON.parse(manifestContent) as WorkspaceManifest;
  const noActorManifest: WorkspaceManifest = { ...currentManifest, members: [], updatedAt: new Date().toISOString() };
  // Restore one owner (required by schema) that is not the local actor
  noActorManifest.members.push({ subject: "user:other-owner", role: "owner" });
  await Bun.write(manifestPath, JSON.stringify(noActorManifest, null, 2) + "\n");

  // Now try to list-proposals for this workspace — should fail with authorization error
  const listResult = await invoke(cwd, ["list-proposals", manifest.id]);
  expect(listResult.exitCode).toBe(1);
  // The authorization gate throws WorkspaceServiceError with code "access_denied",
  // but the message is the authorization result code ("role_revoked" for no role)
  expect(listResult.stderr).toContain("role_revoked");
}, CLI_SPAWN_TIMEOUT_MS);

// The security acknowledgement has to be REAL. `consumeConfirmToken` refuses a
// `needs-approval` proposal unless the token carries `securityAcknowledged:
// true`, and the CLI used to pass that literal on every invocation — so the gate
// could not fire, and the error text promising "explicit human acknowledgement
// of the proposal security findings" described something that never happened.
//
// Reverting to the pre-0.2.74 shape is not the fix either: with no flag at all,
// a `needs-approval` proposal could never be accepted by any route. A dead end
// and a silent bypass are both wrong. These two tests pin the middle: the gate
// refuses without the flag, and honours it with one.
async function seedProposal(cwd: string, workspaceId: string, proposalId: string, gate: "pass" | "needs-approval"): Promise<void> {
  const dir = path.join(cwd, ".metaproject", "workspaces", workspaceId, "proposals");
  await mkdir(dir, { recursive: true });
  await writeFile(
    path.join(dir, `${proposalId}.json`),
    `${JSON.stringify({ schemaVersion: "1.0", id: proposalId, workspaceId, security: { gate, redacted: true }, evidence: [{ uri: "./evidence/secret.txt" }] })}\n`,
  );
}

test("confirm-review refuses a needs-approval proposal until the reviewer acknowledges the finding", async () => {
  const cwd = await realpath(await mkdtemp(path.join(tmpdir(), "keryx-confirm-review-gate-")));
  await seedProposal(cwd, "workspace-a", "proposal-a", "needs-approval");

  const refused = await invoke(cwd, ["confirm-review", "workspace-a", "proposal-a"]);
  expect(refused.exitCode).toBe(1);
  // The reviewer is told WHAT they would be acknowledging — an acknowledgement
  // of something never shown is the defect, not the fix.
  expect(refused.stderr).toContain("needs-approval");
  expect(refused.stderr).toContain("./evidence/secret.txt");
  expect(refused.stderr).toContain("--acknowledge-security");
  // …and the ready-to-copy command, flag included — prose alone was what let an
  // operator re-run the plain command and mint another unacknowledged token.
  expect(refused.stderr).toContain("confirm-review workspace-a proposal-a --acknowledge-security");

  const acknowledged = await invoke(cwd, ["confirm-review", "workspace-a", "proposal-a", "--acknowledge-security"]);
  expect(acknowledged.exitCode).toBe(0);
  const minted = JSON.parse(acknowledged.stdout) as { token: string; securityGate: string; securityAcknowledged: boolean };
  expect(minted.token).toBeTruthy();
  expect(minted.securityGate).toBe("needs-approval");
  expect(minted.securityAcknowledged).toBe(true);
  // Assert the STORED token, not the printed line. The first draft of this test
  // checked stdout only, and restoring the exact shipped
  // `securityAcknowledged: true` left it green — a test that reads the report
  // instead of the thing, which is the same defect it was written to catch.
  const stored = JSON.parse(await readFile(confirmTokenPath(cwd, "workspace-a", "proposal-a"), "utf8")) as { securityAcknowledged?: boolean };
  expect(stored.securityAcknowledged).toBe(true);
}, CLI_SPAWN_TIMEOUT_MS);

test("confirm-review does not claim an acknowledgement a clean proposal never needed, and refuses one it cannot read", async () => {
  const cwd = await realpath(await mkdtemp(path.join(tmpdir(), "keryx-confirm-review-pass-")));
  await seedProposal(cwd, "workspace-a", "proposal-clean", "pass");

  const clean = await invoke(cwd, ["confirm-review", "workspace-a", "proposal-clean"]);
  expect(clean.exitCode).toBe(0);
  const minted = JSON.parse(clean.stdout) as { securityGate: string; securityAcknowledged: boolean };
  expect(minted.securityGate).toBe("pass");
  // Not `true`: a token for a clean proposal must not carry a claim that a human
  // reviewed findings, because there were none and nobody did. Checked on disk,
  // because the printed value and the persisted value are different claims.
  expect(minted.securityAcknowledged).toBe(false);
  const storedClean = JSON.parse(await readFile(confirmTokenPath(cwd, "workspace-a", "proposal-clean"), "utf8")) as { securityAcknowledged?: boolean };
  expect(storedClean.securityAcknowledged).toBeUndefined();

  // "I could not read the gate" is not "the gate passed".
  const missing = await invoke(cwd, ["confirm-review", "workspace-a", "proposal-absent"]);
  expect(missing.exitCode).toBe(1);
  expect(missing.stderr).toContain("security gate is unknown");
}, CLI_SPAWN_TIMEOUT_MS);

test("workspace propose refuses a note the security gate blocks, and creates no proposal", async () => {
  // The same guard exists in two places — this CLI handler and the harness
  // `workspace_propose` tool — and only the harness copy had a test. A guard
  // duplicated across write paths is only as good as its least-tested copy, and
  // this is the copy a human runs.
  const cwd = await realpath(await mkdtemp(path.join(tmpdir(), "keryx-workspace-blocked-note-")));
  await mkdir(path.join(cwd, ".metaproject"), { recursive: true });
  await writeFile(path.join(cwd, ".metaproject", "metaproject.json"), JSON.stringify({ modules: { security: { enabled: true } } }), "utf8");
  await writeFile(path.join(cwd, ".metaproject", "security.config.json"), JSON.stringify({ mode: "enforced" }), "utf8");
  await mkdir(path.join(cwd, "src"), { recursive: true });
  await writeFile(path.join(cwd, "src", "a.ts"), "export {};\n");

  const created = await invoke(cwd, ["create", "--title", "Blocked note workspace", "--component", "./src/a.ts"]);
  expect(created.exitCode).toBe(0);
  const { id: workspaceId } = JSON.parse(created.stdout) as { id: string };

  // A REAL session, in a data dir the child process shares. Without it, propose
  // fails on "no session matching" — which is exit 1 either way, so the first
  // draft of this test passed while the mutation went unnoticed. The control
  // below proves the session is good, so the failure that follows can only come
  // from the note.
  const dataDir = await realpath(await mkdtemp(path.join(tmpdir(), "keryx-workspace-blocked-note-data-")));
  const handle = createSession({ cwd, title: "Blocked note session", dataDir, provider: "deepseek", model: "deepseek-v4-flash" });
  persistHistory(handle, [
    { role: "user", content: "What does the WorktreePort interface do?", provenance: "project" },
    { role: "assistant", content: "It's the create/remove/merge git-worktree lifecycle seam.", provenance: "model" },
  ]);

  const clean = await invoke(cwd, ["propose", workspaceId, "--kind", "memory-entry", "--session", handle.summary.id, "--note", "an ordinary note"], dataDir);
  if (clean.exitCode !== 0) throw new Error(`control propose failed: ${clean.stderr}`);
  expect(clean.exitCode).toBe(0);

  const proposed = await invoke(cwd, [
    "propose", workspaceId, "--kind", "memory-entry", "--session", handle.summary.id, "--note", `aws_key = AKIA${"A".repeat(16)}`,
  ], dataDir);
  expect(proposed.exitCode).toBe(1);

  // Refusal must be more than a message: nothing durable may exist afterwards.
  // Exactly one proposal exists — the clean one. The blocked note added nothing.
  const landed = await readdir(path.join(cwd, ".metaproject", "workspaces", workspaceId, "proposals")).catch(() => [] as string[]);
  expect(landed.filter((entry) => entry.endsWith(".json"))).toHaveLength(1);
}, CLI_SPAWN_TIMEOUT_MS);

// --- Flow 242 lane D: what the CLI and MCP say about a reference into deleted
// --- knowledge, and whether they say the same thing at the same moment. ------
//
// Measured before the change, on a real project with one referenced wiki page
// deleted and a second still readable: `keryx workspace list` returned `[]` and
// `keryx workspace show` failed with "workspace reference is not resolvable",
// while `workspace.json` was still on disk at `status: "active"`. MCP
// `sac.workspaceShow` for an id that never existed threw an unhandled error
// whose stack trace carried absolute source paths of the machine it ran on.

function mcpTool(name: string) {
  const found = buildToolRegistry().find((entry) => entry.name === name);
  if (!found) throw new Error(`tool "${name}" is not registered`);
  return found;
}

/** One project, one workspace, two referenced wiki pages — the first deleted. */
async function projectWithDeletedReference(): Promise<{ cwd: string; workspaceId: string }> {
  const cwd = await realpath(await mkdtemp(path.join(tmpdir(), "keryx-workspace-forgetting-cli-")));
  await mkdir(path.join(cwd, "wiki"), { recursive: true });
  await writeFile(path.join(cwd, "wiki", "page-a.md"), "Status: accepted\n\nThe retry limit is 3.\n");
  await writeFile(path.join(cwd, "wiki", "page-b.md"), "Status: accepted\n\nThe second page stays.\n");
  const created = await invoke(cwd, ["create", "--title", "Forgetting lane D"]);
  expect(created.exitCode).toBe(0);
  const { id: workspaceId } = JSON.parse(created.stdout) as { id: string };
  expect((await invoke(cwd, ["add-resource", workspaceId, "--kind", "wiki", "--uri", "./wiki/page-a.md"])).exitCode).toBe(0);
  expect((await invoke(cwd, ["add-resource", workspaceId, "--kind", "wiki", "--uri", "./wiki/page-b.md"])).exitCode).toBe(0);
  await rm(path.join(cwd, "wiki", "page-a.md"));
  return { cwd, workspaceId };
}

test("a workspace whose referenced page was deleted is still listed and still shown by the CLI, with the failing reference named", async () => {
  const { cwd, workspaceId } = await projectWithDeletedReference();

  const listed = await invoke(cwd, ["list"]);
  expect(listed.exitCode).toBe(0);
  const entries = JSON.parse(listed.stdout) as Array<{ id: string; status: string; references: { ok: boolean; unresolvable: string[] } }>;
  expect(entries.map((entry) => entry.id)).toEqual([workspaceId]);
  expect(entries[0]!.status).toBe("active");
  expect(entries[0]!.references.ok).toBe(false);
  expect(entries[0]!.references.unresolvable).toEqual(["./wiki/page-a.md"]);

  const shown = await invoke(cwd, ["show", workspaceId]);
  expect(shown.exitCode).toBe(0);
  const manifest = JSON.parse(shown.stdout) as { id: string; references: { unresolvable: string[]; resources: Array<{ uri: string; state: string }> } };
  expect(manifest.id).toBe(workspaceId);
  expect(manifest.references.unresolvable).toEqual(["./wiki/page-a.md"]);
  expect(manifest.references.resources.find((entry) => entry.uri === "./wiki/page-b.md")!.state).toBe("resolved");

  // "It exists and one reference is gone", "it never existed" and "it exists
  // and I cannot read it" stay THREE different answers on this surface — the
  // collapse of the three into one is the defect this lane exists to close.
  const never = await invoke(cwd, ["show", "workspace-never-existed00"]);
  expect(never.exitCode).toBe(1);
  expect(never.stderr).toContain("not-found");

  await mkdir(path.join(cwd, ".metaproject", "workspaces", "workspace-corrupt0000"), { recursive: true });
  await writeFile(path.join(cwd, ".metaproject", "workspaces", "workspace-corrupt0000", "workspace.json"), "{ not json");
  const unreadable = await invoke(cwd, ["show", "workspace-corrupt0000"]);
  expect(unreadable.exitCode).toBe(1);
  expect(unreadable.stderr).toContain("unreadable");
  expect(unreadable.stderr).not.toContain("not-found");
}, CLI_SPAWN_TIMEOUT_MS);

test("CLI and MCP do not disagree about the same workspace at the same moment, and MCP names a missing workspace instead of throwing a stack trace", async () => {
  const { cwd, workspaceId } = await projectWithDeletedReference();

  const cliList = JSON.parse((await invoke(cwd, ["list"])).stdout) as Array<{ id: string; references: { unresolvable: string[] } }>;
  const mcpList = await mcpTool("sac.workspaceList").invoke(cwd, {}, { transport: "stdio" }) as Array<{ id: string; references: { unresolvable: string[] } }>;
  expect(mcpList.map((entry) => entry.id)).toEqual(cliList.map((entry) => entry.id));
  expect(mcpList.map((entry) => entry.id)).toEqual([workspaceId]);
  expect(mcpList[0]!.references.unresolvable).toEqual(cliList[0]!.references.unresolvable);

  const cliShow = JSON.parse((await invoke(cwd, ["show", workspaceId])).stdout) as { id: string; references: { unresolvable: string[] } };
  const mcpShow = await mcpTool("sac.workspaceShow").invoke(cwd, { workspaceId }, { transport: "stdio" }) as { id: string; references: { unresolvable: string[] } };
  expect(mcpShow.id).toBe(cliShow.id);
  expect(mcpShow.references.unresolvable).toEqual(cliShow.references.unresolvable);

  // An id that never existed is an ordinary named result on this surface — not
  // a throw, and above all not a stack trace naming this machine's own paths.
  let threw: unknown;
  const missing = await mcpTool("sac.workspaceShow")
    .invoke(cwd, { workspaceId: "workspace-never-existed00" }, { transport: "stdio" })
    .catch((error: unknown) => { threw = error; return undefined; });
  expect(threw).toBeUndefined();
  expect(missing).toMatchObject({ code: "sac_workspace_not_found", workspaceId: "workspace-never-existed00" });
  expect(JSON.stringify(missing)).not.toContain("workspace-service.ts");
  expect(JSON.stringify(missing)).not.toContain(import.meta.dir);
}, CLI_SPAWN_TIMEOUT_MS);


test("catch-up retries preserved Notes only on explicit opt-in, without duplicates or acceptance", async () => {
  const cwd = await realpath(await mkdtemp(path.join(tmpdir(), "preservation-cli-project-")));
  const dataDir = await realpath(await mkdtemp(path.join(tmpdir(), "preservation-cli-data-")));
  try {
    const created = await invoke(cwd, ["create", "--title", "Preserved Notes"], dataDir);
    expect(created.exitCode).toBe(0);
    const { id: workspaceId } = JSON.parse(created.stdout) as { id: string };
    const session = createSession({ cwd, dataDir, title: "Notes only", provider: "openai-codex", model: "gpt-6.1-sol" });
    const receipt = queuePreservedWrapUp(session.dir, JSON.stringify({ workspaceId, seeds: [], notes: { finding: { text: "Durable CLI finding" } } }));
    const outbox = path.join(session.dir, "preservation", "outbox");
    const before = (await readdir(outbox)).sort();
    for (const flags of [[], ["--retry-preservation=false"]]) {
      const report = await invoke(cwd, ["catch-up", "--json", ...flags], dataDir);
      expect(report.exitCode).toBe(0);
      expect(JSON.parse(report.stdout)).not.toHaveProperty("preservationReplay");
      expect((await readdir(outbox)).sort()).toEqual(before);
    }
    const retry = await invoke(cwd, ["catch-up", "--json", "--retry-preservation"], dataDir);
    expect(retry.exitCode).toBe(0);
    expect(JSON.parse(retry.stdout).preservationReplay).toEqual({ proposed: 1, deferred: 0, unbound: 0 });
    expect(await readFile(path.join(outbox, `${receipt.snapshot}.delivered`), "utf8")).toContain(receipt.snapshot);
    const repeated = await invoke(cwd, ["catch-up", "--json", "--retry-preservation=true"], dataDir);
    expect(repeated.exitCode).toBe(0);
    expect(JSON.parse(repeated.stdout).preservationReplay).toEqual({ proposed: 0, deferred: 0, unbound: 0 });
    const proposalDir = path.join(cwd, ".metaproject", "workspaces", workspaceId, "proposals");
    const proposals = (await readdir(proposalDir)).filter(name => name.endsWith(".json"));
    expect(proposals).toHaveLength(1);
    expect(JSON.parse(await readFile(path.join(proposalDir, proposals[0]!), "utf8")).status).toBe("proposed");
    const invalid = await invoke(cwd, ["catch-up", "--retry-preservation=maybe"], dataDir);
    expect(invalid.exitCode).toBe(1);
    expect(invalid.stderr).toContain("expected true or false");
  } finally {
    await rm(cwd, { recursive: true, force: true });
    await rm(dataDir, { recursive: true, force: true });
  }
}, CLI_SPAWN_TIMEOUT_MS);

test("explicit preservation retry retains corrupt and unbound evidence", async () => {
  const cwd = await realpath(await mkdtemp(path.join(tmpdir(), "preservation-cli-deferred-")));
  const dataDir = await realpath(await mkdtemp(path.join(tmpdir(), "preservation-cli-deferred-data-")));
  try {
    const created = await invoke(cwd, ["create", "--title", "Deferred preservation"], dataDir);
    expect(created.exitCode).toBe(0);
    const { id: workspaceId } = JSON.parse(created.stdout) as { id: string };
    for (const bound of [true, false]) {
      const session = createSession({ cwd, dataDir, title: "Retained evidence", provider: "openai-codex", model: "gpt-6.1-sol" });
      const receipt = queuePreservedWrapUp(session.dir, JSON.stringify({ ...(bound ? { workspaceId } : {}), seeds: [], notes: { finding: { text: "Retained finding" } } }));
      if (bound) await writeFile(path.join(session.dir, "preservation", "generations", `${receipt.snapshot}.json`), "{}");
    }
    const retry = await invoke(cwd, ["catch-up", "--json", "--retry-preservation"], dataDir);
    expect(retry.exitCode).toBe(0);
    expect(JSON.parse(retry.stdout).preservationReplay).toEqual({ proposed: 0, deferred: 1, unbound: 1 });
    const listed = await invoke(cwd, ["list-proposals", workspaceId], dataDir);
    expect(listed.exitCode).toBe(0);
    expect(JSON.parse(listed.stdout)).toEqual([]);
  } finally {
    await rm(cwd, { recursive: true, force: true });
    await rm(dataDir, { recursive: true, force: true });
  }
}, CLI_SPAWN_TIMEOUT_MS);
