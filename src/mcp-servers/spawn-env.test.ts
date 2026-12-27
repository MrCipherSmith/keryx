import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { EXTERNAL_ENV_DENY, EXTERNAL_ENV_PREFIX_SWEEPS } from "../harness/external/env";
import { noteSavedCredentialEnv, savedCredentialEnvKeys } from "../lib/shell-config";
import { buildMcpChildEnv } from "./spawn-env";

/** A fresh temp config dir with its own `auth.json` declaring one custom envKey. */
function configDirDeclaring(envKey: string, value = "unused-declared-value"): string {
  const dir = mkdtempSync(path.join(tmpdir(), "keryx-spawn-env-declared-"));
  writeFileSync(path.join(dir, "auth.json"), JSON.stringify({ apiKeys: { [envKey]: value } }));
  return dir;
}

// `buildMcpChildEnv` now defaults its by-name strip to a UNION that includes
// `declaredCredentialEnvKeys(configDir)` (flow 296 follow-up) — a real disk
// read of `auth.json` whenever a call in this file omits `configDir`, which
// every pre-existing test here does. `keryxConfigDir` (`../lib/config-dir.ts`)
// resolves `dir === undefined` through `XDG_DATA_HOME`/`APPDATA`, so pointing
// THOSE at an isolated, empty, never-written temp directory for the run of
// this file — restored after — makes every such call hermetic without
// touching two dozen call sites individually: "a unit test has no business
// opening the operator's credential file" (review of the flow 296 follow-up).
// Tests that specifically exercise the disk-based half pass their own
// `configDir` (`configDirDeclaring` above), which always wins over this.
let savedXdgDataHome: string | undefined;
let savedAppData: string | undefined;
beforeAll(() => {
  savedXdgDataHome = process.env.XDG_DATA_HOME;
  savedAppData = process.env.APPDATA;
  const isolated = mkdtempSync(path.join(tmpdir(), "keryx-spawn-env-isolated-xdg-"));
  process.env.XDG_DATA_HOME = isolated;
  process.env.APPDATA = isolated;
});
afterAll(() => {
  if (savedXdgDataHome === undefined) delete process.env.XDG_DATA_HOME;
  else process.env.XDG_DATA_HOME = savedXdgDataHome;
  if (savedAppData === undefined) delete process.env.APPDATA;
  else process.env.APPDATA = savedAppData;
});

describe("a third-party MCP server does not inherit keryx's credentials", () => {
  test("every name on the shared deny list is stripped", () => {
    // Asserted against the LIST, not against a copy of it here. A name added
    // to `EXTERNAL_ENV_DENY` tomorrow is covered without touching this test;
    // a hardcoded list would keep passing while the real one grew.
    const parent = Object.fromEntries(EXTERNAL_ENV_DENY.map((name) => [name, "secret"]));
    const env = buildMcpChildEnv({ parent: { ...parent, PATH: "/usr/bin" } });

    for (const name of EXTERNAL_ENV_DENY) {
      expect(env[name]).toBeUndefined();
    }
    expect(env.PATH).toBe("/usr/bin");
  });

  test("every swept namespace is swept", () => {
    const parent: Record<string, string> = {};
    for (const prefix of EXTERNAL_ENV_PREFIX_SWEEPS) parent[`${prefix}THING`] = "x";

    const env = buildMcpChildEnv({ parent });
    expect(Object.keys(env)).toEqual([]);
  });

  test("the deny list is not empty, so the two tests above are not vacuous", () => {
    expect(EXTERNAL_ENV_DENY.length).toBeGreaterThan(0);
    expect(EXTERNAL_ENV_PREFIX_SWEEPS.length).toBeGreaterThan(0);
  });
});

describe("the EIGHTEEN a real spawn found still leaking after the first fix", () => {
  // Not a list I wrote: this is what an independent verifier read out of a
  // child process whose command was `env | sort`, on a branch where the
  // suite was green and `spawn-env.test.ts` asserted the nine names from
  // the report. That is the whole lesson — the old test could not have
  // failed on any of these.
  // Name AND value, because one of these is only a credential by its
  // value. `DATABASE_URL=secret` is not a secret; the connection string
  // the verifier actually observed is. Giving every entry the placeholder
  // "secret" would have made this test assert a rule the code should not
  // have.
  const STILL_LEAKING: Array<[string, string]> = [
    ["ANTHROPIC_KEY", "sk-ant-bare"],
    ["OPENAI_KEY", "sk-openai-bare"],
    ["SSH_KEY", "/home/u/.ssh/id_ed25519"],
    ["SUPABASE_SERVICE_ROLE_KEY", "srk-secret"],
    ["PGPASSWORD", "pg_secret"],
    ["MYSQL_PWD", "mysql_secret"],
    ["PGPASSFILE", "/home/u/.pgpass"],
    ["NPM_CONFIG__AUTH", "bmFtZTpwdw=="],
    ["AUTHORIZATION", "Bearer abc"],
    ["JWT", "eyJ"],
    ["BW_SESSION", "bwsess"],
    ["OP_SESSION_myacct", "opsess"],
    ["KUBECONFIG", "/home/u/.kube/config"],
    ["NETRC", "/home/u/.netrc"],
    ["GNUPGHOME", "/home/u/.gnupg"],
    ["CLOUDSDK_CONFIG", "/home/u/.config/gcloud"],
    ["DOCKER_HOST", "tcp://1.2.3.4:2375"],
    ["DATABASE_URL", "postgres://u:hunter2@db/app"],
  ];

  test("none of them reaches the child now", () => {
    const parent = Object.fromEntries(STILL_LEAKING);
    const env = buildMcpChildEnv({ parent: { ...parent, PATH: "/usr/bin" } });
    expect(Object.keys(env)).toEqual(["PATH"]);
  });
});

describe("the credentials the FIRST version of this module leaked", () => {
  // Every name here went straight through when this file reused
  // `EXTERNAL_ENV_DENY` alone — a list whose own docstring says
  // `ANTHROPIC_API_KEY` is on it "to make the SUBSCRIPTION work, not for
  // secrecy". Found in the review of PR #522.
  const LEAKED = [
    "SSH_AUTH_SOCK",
    "OPENAI_API_KEY",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "GITHUB_TOKEN",
    "GH_TOKEN",
    "NPM_TOKEN",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_ACCESS_KEY_ID",
  ];

  test("none of them reaches the child", () => {
    const parent = Object.fromEntries(LEAKED.map((n) => [n, "secret"]));
    const env = buildMcpChildEnv({ parent: { ...parent, PATH: "/usr/bin", HOME: "/home/u" } });

    expect(Object.keys(env).sort()).toEqual(["HOME", "PATH"]);
  });
});

describe("what it does NOT do", () => {
  test("no agent-CLI contract is stamped on an MCP server", () => {
    // `buildExternalChildEnv` writes KERYX_EXTERNAL_DEPTH, FORCE_COLOR and
    // NO_COLOR — a delegation-depth and output contract with external agent
    // CLIs. An MCP server honours none of it.
    const env = buildMcpChildEnv({ parent: { PATH: "/usr/bin" } });
    expect(env).toEqual({ PATH: "/usr/bin" });
  });

  test("an undefined parent value is dropped, not copied as the string 'undefined'", () => {
    const env = buildMcpChildEnv({ parent: { A: undefined, B: "b" } });
    expect(env).toEqual({ B: "b" });
  });
});

describe("keryx's own saved-credential names never reach a launched MCP server (flow 296 AC1/AC2)", () => {
  // AC1: `keryx acp` and `keryx shell` both resolve providers by loading
  // saved keys into `process.env` (`applySavedApiKeys`/`noteSavedCredentialEnv`
  // in `../lib/shell-config`). A CUSTOM `llm-providers.json` provider may keep
  // its key under any name at all — one with none of KEY/TOKEN/SECRET in it
  // survives `isDeniedForMcpChild`'s shape sweep untouched, so this needs its
  // own strip, by the exact name keryx recorded.
  test("a saved provider key under a name with none of KEY, TOKEN or SECRET is stripped", () => {
    const env = buildMcpChildEnv({
      parent: { PATH: "/usr/bin", MY_LLM_GATEWAY: "saved-value", HOME: "/home/u" },
      savedCredentialKeys: new Set(["MY_LLM_GATEWAY"]),
    });
    expect(env).toEqual({ PATH: "/usr/bin", HOME: "/home/u" });
  });

  test("an ordinary variable that merely happens to share no saved name still gets through", () => {
    const env = buildMcpChildEnv({
      parent: { PATH: "/usr/bin", OTHER_THING: "x" },
      savedCredentialKeys: new Set(["MY_LLM_GATEWAY"]),
    });
    expect(env).toEqual({ PATH: "/usr/bin", OTHER_THING: "x" });
  });

  // AC2: an operator who writes the server's OWN `env` block by that exact
  // name has asked for it, in a file they authored — explicit configuration
  // wins over the saved-key strip, same as it already wins over the
  // shape-based deny list (see "the server's own env block" below).
  test("the server's own env block hands over a saved-credential name deliberately", () => {
    const env = buildMcpChildEnv({
      parent: { MY_LLM_GATEWAY: "saved-value" },
      serverEnv: { MY_LLM_GATEWAY: "operator-chosen" },
      savedCredentialKeys: new Set(["MY_LLM_GATEWAY"]),
    });
    expect(env.MY_LLM_GATEWAY).toBe("operator-chosen");
  });

  // Not an isolated Set this time: proves the REAL wiring — the function's
  // default parameter reaches into `../lib/shell-config`'s live record of
  // what THIS process loaded, the same record `keryx shell`'s provider
  // resolution and `keryx acp`'s populate via `noteSavedCredentialEnv`. A
  // uniquely-named variable, because that record is process-lifetime and
  // add-only — this must not collide with a name another test in this
  // process asserts about.
  test("with no override, the default reaches keryx's real saved-credential record", () => {
    // NOT `KERYX_`-prefixed: that namespace is already swept by
    // `isDeniedForMcpChild` for an unrelated reason (AC10, the bus
    // identity), which would mask whether THIS strip — the saved-credential
    // one — is what removed it.
    const marker = `TEST_MARKER_SAVED_GATEWAY_${Math.random().toString(36).slice(2)}`;
    noteSavedCredentialEnv([marker]);
    expect(savedCredentialEnvKeys().has(marker)).toBe(true);

    const env = buildMcpChildEnv({ parent: { PATH: "/usr/bin", [marker]: "saved-value" } });
    expect(env).toEqual({ PATH: "/usr/bin" });
  });
});

describe("the by-name strip holds even when nothing has loaded the key into THIS process yet (PR #657 review of flow 296)", () => {
  // The singleton (`savedCredentialEnvKeys()`) is populated only by
  // `applySavedApiKeys()`/`noteSavedCredentialEnv` — TUI startup,
  // `serve-runner.ts`, `keryx acp`. The `keryx shell` READLINE surface
  // (`--no-tui`/`--print`/non-TTY) never calls it, and `keryx mcp doctor`
  // resolves no provider at all, so on those paths the singleton was EMPTY
  // and the by-name strip removed nothing — protection by coincidence, not
  // by construction. `buildMcpChildEnv` now also unions in
  // `declaredCredentialEnvKeys(configDir)`: the same names read straight off
  // `auth.json`, independent of whether this run loaded them.
  test("a custom envKey declared in a temp config dir's auth.json is stripped, with an EMPTY singleton", () => {
    const envKey = `DECLARED_UNIT_GATEWAY_${Math.random().toString(36).slice(2)}`;
    expect(savedCredentialEnvKeys().has(envKey)).toBe(false); // never noted — the singleton knows nothing of it
    const configDir = configDirDeclaring(envKey);

    const env = buildMcpChildEnv({
      parent: { PATH: "/usr/bin", [envKey]: "sentinel-parent-value" },
      configDir,
    });
    // Fails without the fix: an empty singleton and a shape that matches no
    // pattern rule used to mean nothing was stripped.
    expect(env).toEqual({ PATH: "/usr/bin" });
  });

  test("a name the config dir does NOT declare still gets through — the union does not over-strip", () => {
    const declaredKey = `DECLARED_UNIT_GATEWAY_${Math.random().toString(36).slice(2)}`;
    const configDir = configDirDeclaring(declaredKey);

    const env = buildMcpChildEnv({
      parent: { PATH: "/usr/bin", UNRELATED_THING: "x" },
      configDir,
    });
    expect(env).toEqual({ PATH: "/usr/bin", UNRELATED_THING: "x" });
  });

  test("an explicit savedCredentialKeys override replaces the union entirely — the disk lookup is skipped", () => {
    const declaredKey = `DECLARED_UNIT_GATEWAY_${Math.random().toString(36).slice(2)}`;
    const configDir = configDirDeclaring(declaredKey);

    // The override names a DIFFERENT key; `declaredKey` is present in the
    // parent but the disk lookup this `configDir` would trigger is bypassed
    // entirely once `savedCredentialKeys` is given — full test isolation.
    const env = buildMcpChildEnv({
      parent: { PATH: "/usr/bin", [declaredKey]: "x" },
      configDir,
      savedCredentialKeys: new Set(["SOME_OTHER_NAME"]),
    });
    expect(env).toEqual({ PATH: "/usr/bin", [declaredKey]: "x" });
  });

  test("an unreadable config dir fails closed: no throw, and the singleton + shape strip still run", () => {
    const configDir = path.join(tmpdir(), "keryx-spawn-env-declared-does-not-exist");
    expect(() =>
      buildMcpChildEnv({ parent: { PATH: "/usr/bin", GITHUB_TOKEN: "shape-caught" }, configDir }),
    ).not.toThrow();
    const env = buildMcpChildEnv({ parent: { PATH: "/usr/bin", GITHUB_TOKEN: "shape-caught" }, configDir });
    expect(env).toEqual({ PATH: "/usr/bin" });
  });
});

describe("the server's own env block", () => {
  test("is applied, and wins over the inherited value", () => {
    const env = buildMcpChildEnv({ parent: { PATH: "/usr/bin", X: "parent" }, serverEnv: { X: "server" } });
    expect(env.X).toBe("server");
  });

  test("can hand over a denied name deliberately, because the operator named it", () => {
    // The strip is about what leaks by default. An operator who writes
    // `"env": {"ANTHROPIC_API_KEY": "..."}` in a file they authored has asked
    // for exactly that.
    const denied = EXTERNAL_ENV_DENY[0] as string;
    const env = buildMcpChildEnv({ parent: { [denied]: "leaked" }, serverEnv: { [denied]: "chosen" } });
    expect(env[denied]).toBe("chosen");
  });
});
