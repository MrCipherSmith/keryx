// A key goes to a `--base-url` address only when the person named the provider in the same command, or the saved
// selection the command uses already is that provider at that address. Every server here is on 127.0.0.1 and records
// what reaches it. A child process is given an address by name and that server as its HTTP proxy, because a provider
// that is sent a key refuses a loopback address before it dials. The keys are made up, and HTTPS goes to a closed port.
import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadShellConfig } from "../lib/shell-config";
import { detectProviders } from "./select";
import { resolveTuiStartup, shellCommand } from "./shell";
import { SAFE_BUN_SPAWN_ARGS } from "../lib/safe-exec";

const CLI = join(import.meta.dir, "..", "cli.ts");
const KEYS = {
  anthropic: ["ANTHROPIC_API_KEY", "sk-test-anthropic-0001"],
  openai: ["OPENAI_API_KEY", "sk-test-openai-0002"],
  gemini: ["GEMINI_API_KEY", "test-gemini-0003"],
  openrouter: ["OPENROUTER_API_KEY", "sk-test-openrouter-0004"],
} as const;
/** A name that resolves nowhere: what is sent to it arrives at the proxy. */
const ADDRESS = "http://lanbox.example.invalid:11434";
const ENV_NAMES = Object.values(KEYS).map(([name]) => name);

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** A server that writes down every request; `ollama` makes it answer like a local model server. */
function listen(ollama = false): { url: string; seen: { path: string; text: string }[] } {
  const seen: { path: string; text: string }[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      seen.push({ path: url.pathname, text: `${request.url} ${JSON.stringify([...request.headers])} ${await request.text()}` });
      if (ollama && url.pathname === "/api/tags") return Response.json({ models: [{ name: "test-model" }] });
      if (ollama && url.pathname === "/v1/chat/completions") {
        const chunk = { choices: [{ index: 0, delta: { content: "local reply" }, finish_reason: "stop" }] };
        return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, {
          headers: { "content-type": "text/event-stream" },
        });
      }
      return new Response("not found", { status: 404 });
    },
  });
  cleanups.push(() => server.stop(true));
  return { url: `http://127.0.0.1:${server.port}`, seen };
}

function carriesAKey(seen: { text: string }[]): boolean {
  return seen.some((request) => Object.values(KEYS).some(([, value]) => request.text.includes(value)));
}

function scratch(config?: Record<string, unknown>): { home: string; config: string } {
  const home = mkdtempSync(join(tmpdir(), "keryx-base-url-"));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const dir = join(home, "config", "keryx");
  mkdirSync(dir, { recursive: true });
  if (config !== undefined) writeFileSync(join(dir, "auth.json"), JSON.stringify(config));
  return { home, config: dir };
}

async function runShell(args: string[], keys: (keyof typeof KEYS)[], proxy: string, config?: Record<string, unknown>) {
  const { home } = scratch();
  if (config !== undefined) {
    mkdirSync(join(home, "data", "keryx"), { recursive: true });
    writeFileSync(join(home, "data", "keryx", "auth.json"), JSON.stringify(config));
  }
  const cwd = join(home, "project");
  mkdirSync(cwd);
  const proc = Bun.spawn([process.execPath, ...SAFE_BUN_SPAWN_ARGS, CLI, "shell", "--no-tui", ...args, "-p", "say hi"], {
    cwd,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    timeout: 40_000,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: home,
      XDG_DATA_HOME: join(home, "data"),
      XDG_CONFIG_HOME: join(home, "config"),
      XDG_STATE_HOME: join(home, "state"),
      XDG_CACHE_HOME: join(home, "cache"),
      HTTP_PROXY: proxy,
      HTTPS_PROXY: "http://127.0.0.1:9",
      NO_PROXY: "127.0.0.1,localhost",
      ...Object.fromEntries(keys.map((key) => [KEYS[key][0], KEYS[key][1]])),
    },
  });
  const [code, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { code, stdout, stderr };
}

for (const provider of Object.keys(KEYS) as (keyof typeof KEYS)[]) {
  test(`--print: ${provider}'s key is not sent to an address no model server answers at`, async () => {
    const server = listen();
    const run = await runShell(["--base-url", ADDRESS], [provider], server.url);
    expect(run.stderr).toContain(`no model server answers at ${ADDRESS}`);
    expect(run.stderr).toContain("--provider");
    expect(run.code).toBe(1);
    expect(server.seen.map((request) => request.path)).toEqual(["/api/tags"]);
    expect(carriesAKey(server.seen)).toBe(false);
  }, 60_000);

  test(`--print: --provider ${provider} with --base-url still calls it there`, async () => {
    const server = listen();
    await runShell(["--provider", provider, "--model", "some-model", "--base-url", ADDRESS], [provider], server.url);
    expect(server.seen.some((request) => request.text.includes(KEYS[provider][1]))).toBe(true);
  }, 60_000);

  test(`full screen: a saved ${provider} selection does not follow --base-url`, async () => {
    const [envName, key] = KEYS[provider];
    const saved = Object.fromEntries(ENV_NAMES.map((name) => [name, process.env[name]]));
    cleanups.push(() => {
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    });
    process.env[envName] = key;
    const server = listen();
    const { config } = scratch({ provider, model: "some-model" });
    const startup = await resolveTuiStartup({
      baseUrl: server.url,
      detect: () => detectProviders({ fetch: globalThis.fetch, env: process.env, baseUrl: server.url, configDir: config }),
      configDir: config,
    });
    expect(startup.initial).toBeUndefined();
    expect(startup.detected).toEqual([]);
    expect(startup.refused).toContain(server.url);
    expect(carriesAKey(server.seen)).toBe(false);
  });
}

test("full screen: the shell stops before it opens when nothing answers at the address", async () => {
  const server = listen();
  const { config } = scratch({ provider: "openrouter", model: "some/model" });
  const written: string[] = [];
  const write = process.stderr.write;
  let opened = false;
  try {
    process.stderr.write = ((text: string) => (written.push(String(text)), true)) as typeof process.stderr.write;
    await shellCommand(["--base-url", server.url], {
      cacheDir: config,
      isTty: true,
      checkVersion: () => new Promise(() => {}),
      launchAgent: async () => (opened = true),
    });
    expect(process.exitCode).toBe(1);
  } finally {
    process.stderr.write = write;
    process.exitCode = 0;
  }
  expect(opened).toBe(false);
  expect(written.join("")).toContain(`no model server answers at ${server.url}`);
  expect(server.seen.map((request) => request.path)).toEqual(["/api/tags"]);
});

test("full screen: a saved selection already at that address is used, and so is a named provider", async () => {
  const address = "https://gateway.example";
  const { config } = scratch({ provider: "openrouter", model: "some/model", baseUrls: { openrouter: address } });
  const never = (): Promise<never> => Promise.reject(new Error("nothing to detect"));
  const same = await resolveTuiStartup({ baseUrl: `${address}/`, detect: never, configDir: config });
  expect(same.initial).toEqual({ provider: "openrouter", model: "some/model", baseUrl: `${address}/` });

  const named = await resolveTuiStartup({
    providerArg: "anthropic",
    baseUrl: "https://other.example",
    detect: async () => [{ name: "anthropic", models: ["claude-test"] }],
    configDir: config,
  });
  expect(named.initial).toEqual({ provider: "anthropic", model: "claude-test", baseUrl: "https://other.example" });
});

test("full screen: a model server at the address is the only choice, whatever endpoint was saved for it", async () => {
  const server = listen(true);
  const { config } = scratch({ provider: "anthropic", model: "some-model", baseUrls: { ollama: "http://127.0.0.1:9" } });
  const startup = await resolveTuiStartup({
    baseUrl: server.url,
    detect: () => detectProviders({ fetch: globalThis.fetch, env: {}, baseUrl: server.url, configDir: config }),
    configDir: config,
  });
  expect(startup.refused).toBeUndefined();
  expect(startup.detected).toEqual([{ name: "ollama", models: ["test-model"], baseUrl: server.url }]);
});

test("--print: a local model server still works without --provider, and gets no key", async () => {
  const server = listen(true);
  const run = await runShell(["--base-url", server.url], ["anthropic", "openai", "gemini", "openrouter"], server.url);
  expect(run.stdout).toContain("local reply");
  expect(run.code).toBe(0);
  expect(carriesAKey(server.seen)).toBe(false);
}, 60_000);

test("--print: exits 1 when the model call failed", async () => {
  const server = listen();
  const run = await runShell(["--provider", "openai", "--model", "some-model", "--base-url", ADDRESS, "--retry-limit", "1"], ["openai"], server.url);
  expect(run.stdout).toContain("[error]");
  expect(run.code).toBe(1);
}, 60_000);

test("a saved baseUrl is applied only to the provider it was saved with", () => {
  const left = "http://127.0.0.1:9/left-behind";
  for (const provider of [...Object.keys(KEYS), "deepseek-2", "my-gateway"]) {
    const { config } = scratch({ provider, model: "m", baseUrl: left });
    expect(loadShellConfig(config).baseUrl).toBeUndefined();
    const own = scratch({ provider, model: "m", baseUrl: left, baseUrls: { [provider]: left } });
    expect(loadShellConfig(own.config).baseUrl).toBe(left);
  }
  const local = scratch({ provider: "ollama", model: "m", baseUrl: left });
  expect(loadShellConfig(local.config).baseUrl).toBe(left);
});

// Two saved addresses: a provider named by flag is called at its own, never at the other provider's.
const SAVED = { provider: "anthropic", model: "other", baseUrl: "http://other.example.invalid", baseUrls: { anthropic: "http://other.example.invalid", openai: ADDRESS } };

test("full screen: --provider with --model uses the address saved for that provider, and --base-url wins", async () => {
  const { config } = scratch(SAVED);
  const detect = (): Promise<never> => Promise.reject(new Error("nothing to detect"));
  const start = async (providerArg: string, baseUrl?: string) =>
    (await resolveTuiStartup({ providerArg, modelArg: "m", baseUrl, detect, configDir: config })).initial;
  expect(await start("openai")).toEqual({ provider: "openai", model: "m", baseUrl: ADDRESS });
  expect(await start("openai", "https://flag.example")).toEqual({ provider: "openai", model: "m", baseUrl: "https://flag.example" });
  expect(await start("gemini")).toEqual({ provider: "gemini", model: "m" });
});

test("--print: --provider with --model calls the address saved for that provider", async () => {
  const server = listen();
  const run = await runShell(["--provider", "openai", "--model", "some-model", "--retry-limit", "1"], ["openai"], server.url, SAVED);
  expect(run.stdout).toContain(`openai/some-model (${ADDRESS})`);
  const called = server.seen.filter((request) => request.text.includes(KEYS.openai[1]));
  expect(called.length).toBeGreaterThan(0);
  expect(called.every((request) => request.text.startsWith(ADDRESS))).toBe(true);
}, 60_000);

test("--print: --base-url wins over the saved address", async () => {
  const server = listen();
  const flag = "http://flag.example.invalid:11434";
  await runShell(["--provider", "openai", "--model", "some-model", "--base-url", flag, "--retry-limit", "1"], ["openai"], server.url, SAVED);
  const called = server.seen.filter((request) => request.text.includes(KEYS.openai[1]));
  expect(called.length).toBeGreaterThan(0);
  expect(called.every((request) => request.text.startsWith(flag))).toBe(true);
}, 60_000);

test("--print: --provider ollama without --model looks for models at the saved address", async () => {
  const server = listen(true);
  const run = await runShell(["--provider", "ollama"], ["openai"], server.url, { baseUrls: { ollama: server.url } });
  expect(run.stdout).toContain("local reply");
  expect(run.code).toBe(0);
  expect(carriesAKey(server.seen)).toBe(false);
}, 60_000);

/** Types into a `--no-tui` shell: each answer waits for its prompt, and `pick` turns a provider's name into its number. */
async function typeIntoShell(args: string[], proxy: string, config: Record<string, unknown>, steps: { after: string; pick?: string; say?: string }[], until: string) {
  const { home } = scratch();
  const cwd = join(home, "project");
  mkdirSync(cwd);
  mkdirSync(join(home, "data", "keryx"), { recursive: true });
  writeFileSync(join(home, "data", "keryx", "auth.json"), JSON.stringify(config));
  const proc = Bun.spawn([process.execPath, ...SAFE_BUN_SPAWN_ARGS, CLI, "shell", "--no-tui", "--retry-limit", "1", ...args], {
    cwd,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
    timeout: 40_000,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: home,
      XDG_DATA_HOME: join(home, "data"),
      XDG_CONFIG_HOME: join(home, "config"),
      XDG_STATE_HOME: join(home, "state"),
      XDG_CACHE_HOME: join(home, "cache"),
      HTTP_PROXY: proxy,
      HTTPS_PROXY: "http://127.0.0.1:9",
      NO_PROXY: "127.0.0.1,localhost",
      [KEYS.openai[0]]: KEYS.openai[1],
      [KEYS.openrouter[0]]: KEYS.openrouter[1],
    },
  });
  cleanups.push(() => proc.kill());
  const reader = proc.stdout.getReader();
  const decoder = new TextDecoder();
  let output = "";
  let from = 0;
  const waitFor = async (text: string) => {
    while (!output.slice(from).includes(text)) {
      const { done, value } = await reader.read();
      if (done) throw new Error(`the shell ended before "${text}":\n${output}`);
      output += decoder.decode(value, { stream: true });
    }
  };
  for (const step of steps) {
    await waitFor(step.after);
    const answer = step.say ?? new RegExp(`(\\d+)\\. ${step.pick}\\n`).exec(output.slice(from))?.[1];
    expect(answer).toBeDefined();
    from = output.length;
    proc.stdin.write(`${answer}\n`);
    await proc.stdin.flush();
  }
  await waitFor(until);
  proc.kill();
  return output;
}

const PICKED = { baseUrls: { openrouter: ADDRESS } };

test("--no-tui: a provider picked from the list is called at the address saved for it", async () => {
  const server = listen();
  const output = await typeIntoShell(["--agent"], server.url, PICKED, [
    { after: "fake\n", pick: "openrouter" },
    { after: "  1. ", say: "1" },
    { after: "/help for commands", say: "say hi" },
  ], "[error]");
  expect(output).toContain(`(${ADDRESS})`);
  const called = server.seen.filter((request) => request.text.includes(KEYS.openrouter[1]));
  expect(called.map((request) => request.path)).toContain("/v1/chat/completions");
  expect(called.every((request) => request.text.startsWith(ADDRESS))).toBe(true);
}, 60_000);

test("--no-tui: a provider picked with /connect in a chat is called at the address saved for it", async () => {
  const server = listen();
  await typeIntoShell(["--chat", "--provider", "openai", "--model", "some-model"], server.url, PICKED, [
    { after: "/help for commands", say: "/connect" },
    { after: "fake\n", pick: "openrouter" },
    { after: "  1. ", say: "1" },
    { after: "", say: "say hi" },
  ], "[error]");
  const called = server.seen.filter((request) => request.text.includes(KEYS.openrouter[1]));
  expect(called.map((request) => request.path)).toContain("/v1/chat/completions");
  expect(called.every((request) => request.text.startsWith(ADDRESS))).toBe(true);
}, 60_000);

test("--no-tui: another model picked with /models stays at --base-url, not at the saved address", async () => {
  const server = listen();
  const flag = "http://flag.example.invalid:11434";
  await typeIntoShell(["--chat", "--provider", "openrouter", "--model", "some-model", "--base-url", flag], server.url, PICKED, [
    { after: "/help for commands", say: "/models" },
    { after: "openrouter\n", say: "1" },
    { after: "  1. ", say: "1" },
    { after: "", say: "say hi" },
  ], "[error]");
  const called = server.seen.filter((request) => request.text.includes(KEYS.openrouter[1]));
  expect(called.map((request) => request.path)).toContain("/v1/chat/completions");
  expect(called.every((request) => request.text.startsWith(flag))).toBe(true);
}, 60_000);
