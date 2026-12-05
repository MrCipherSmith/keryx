import { afterEach, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { journalAsk } from "../decisions/service";
import { ensureKeryxSubdir, writeOwnerOnlyFileAtomic } from "./config-dir";
import { menuDecisionHost, menuToolInput, publishMenuDecision, type MenuDecision, type MenuDecisionAnswer } from "./menu-decisions";

const mac = process.platform === "darwin" ? test : test.skip;
const cleanup: Array<() => void> = [];
afterEach(() => { for (const close of cleanup.splice(0).reverse()) close(); });

function fixture() {
  const dir = mkdtempSync(path.join(tmpdir(), "keryx-menu-"));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const root = path.join(dir, "menu-decisions");
  const question: MenuDecision = {
    source: "shell", kind: "question", sessionId: "s42", project: "/work/repo", title: "Plan release",
    detail: "Which configuration?", options: [{ id: "a", label: "Alpha" }], allowFreeform: true,
  };
  const answers: MenuDecisionAnswer[] = [];
  function publish(decision = question) {
    const close = publishMenuDecision(decision, { dir, onAnswer: a => { answers.push(a); return true; } });
    cleanup.push(close);
    const name = readdirSync(root).find(file => /^[a-f0-9-]+\.json$/.test(file))!;
    const base = path.join(root, name.slice(0, -5));
    return { base, close, record: JSON.parse(readFileSync(base + ".json", "utf8")) };
  }
  return { dir, root, question, answers, publish };
}

async function receipt(base: string): Promise<boolean> {
  const file = base + ".ack.json";
  for (let i = 0; i < 100 && !existsSync(file); i++) await Bun.sleep(20);
  const applied: boolean = JSON.parse(readFileSync(file, "utf8")).applied;
  rmSync(file);
  return applied;
}

mac("terminal-independent private request only consumes a valid answer while its dialog is open", async () => {
  const f = fixture();
  const { base, record } = f.publish();
  expect(record).toMatchObject({ kind: "question", sessionId: "s42", detail: "Which configuration?", pid: process.pid });
  expect(record.host).toBeUndefined();
  expect(lstatSync(base + ".json").mode & 0o777).toBe(0o600);
  expect(lstatSync(f.root).mode & 0o777).toBe(0o700);
  writeOwnerOnlyFileAtomic(base + ".answer.json", JSON.stringify({ kind: "option", choice: "invented" }));
  expect(await receipt(base)).toBe(false);
  writeOwnerOnlyFileAtomic(base + ".answer.json", JSON.stringify({ kind: "own", text: "Beta" }));
  expect(await receipt(base)).toBe(true);
  expect(f.answers).toEqual([{ kind: "own", text: "Beta" }]);
  expect(existsSync(base + ".json")).toBe(false);
  const next = f.publish();
  expect(next.base).not.toBe(base);
  writeOwnerOnlyFileAtomic(base + ".answer.json", JSON.stringify({ kind: "option", choice: "a" }));
  await Bun.sleep(220);
  expect(f.answers).toHaveLength(1);
  next.close();
  expect(existsSync(next.base + ".json")).toBe(false);
});

for (const fromDesktop of [true, false]) {
  mac(`reopening a pending reason returns to the surface that answered (Desktop: ${fromDesktop})`, async () => {
    const f = fixture();
    const host = { itermSession: "target-tab" };
    let reasonRecord: { host?: typeof host; reasonStep: boolean } | undefined;
    const ask = journalAsk(async (request, dialog) => {
      if (!dialog) throw new Error("Expected a journaled question");
      const base = path.join(f.root, dialog.id + (dialog.step === "reason" ? "-reason" : ""));
      const close = publishMenuDecision({ ...f.question, host, options: request.options }, {
        dir: f.dir, dialog, onAnswer: () => true,
      });
      try {
        const record = JSON.parse(readFileSync(base + ".json", "utf8"));
        if (dialog.step === "reason") {
          reasonRecord = record;
          return "skip";
        }
        expect(record.host).toEqual(host);
        if (fromDesktop) {
          writeOwnerOnlyFileAtomic(base + ".answer.json", JSON.stringify({ kind: "option", choice: "b" }));
          expect(await receipt(base)).toBe(true);
        }
        return "b";
      } finally { close(); }
    }, { cwd: f.dir });
    await ask({ question: "Which?", options: [
      { id: "a", label: "Alpha", description: "", recommended: true }, { id: "b", label: "Beta", description: "" },
    ] });
    expect(reasonRecord?.reasonStep).toBe(true);
    expect(reasonRecord?.host).toEqual(fromDesktop ? undefined : host);
  });
}

mac("private action details never reach disk or enable a blind approval", async () => {
  const f = fixture();
  const { record, base } = f.publish({
    ...f.question, kind: "permission", detail: '{"password":"short"}',
    options: [{ id: "allow", label: "Allow" }, { id: "deny", label: "Deny" }], allowFreeform: false,
  });
  expect(record.detail).not.toContain("short");
  expect(record.options.map((o: {id:string}) => o.id)).toEqual(["deny"]);
  writeOwnerOnlyFileAtomic(base + ".answer.json", JSON.stringify({ kind: "option", choice: "allow" }));
  expect(await receipt(base)).toBe(false);
  writeOwnerOnlyFileAtomic(base + ".answer.json", JSON.stringify({ kind: "option", choice: "deny" }));
  expect(await receipt(base)).toBe(true);
});

mac("next publisher reclaims abandoned request and mailbox after an unclean exit", () => {
  const f = fixture();
  ensureKeryxSubdir(["menu-decisions"], f.dir);
  const base = path.join(f.root, crypto.randomUUID());
  for (const suffix of [".json", ".answer.json", ".ack.json"]) {
    writeFileSync(base + suffix, JSON.stringify({ pid: 2_000_000_000 }), { mode: 0o600 });
    utimesSync(base + suffix, 0, 0);
  }
  f.publish();
  expect(readdirSync(f.root)).toHaveLength(1);
});

test("only host navigation metadata is projected", () => {
  expect(menuDecisionHost({ HC_TERMINAL_ID: "t1", XDG_CONFIG_HOME: "/custom", OTHER: "sensitive" })).toEqual({
    herdrTerminal: "t1", herdrHome: "/custom/herdr-app",
  });
  expect(menuDecisionHost({ ITERM_SESSION_ID: "uuid", ORCA_TERMINAL_HANDLE: "pane" }))
    .toEqual({ itermSession: "uuid", orcaTerminal: "pane" });
  expect(menuDecisionHost({})).toEqual({});
});

test("tool review decodes JSON and withholds escaped secrets or controls", () => {
  expect(menuToolInput(String.raw`{"pass\u0077ord":"short"}`)).toBeUndefined();
  expect(menuToolInput(String.raw`{"command":"echo \u202eevil"}`)).toBeUndefined();
  expect(menuToolInput('{"command":"ls"}')).toContain('"command": "ls"');
});
