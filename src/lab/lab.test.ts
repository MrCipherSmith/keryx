import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { formatReport, judge, judgeToolCall, parseProbes, reportResult, type LabCheck, type LabReport } from "./check";
import { Docker, exec, hardening, networkProblem, type Exec, type ExecResult } from "./docker";
import { gateArgs, modelThreads, promptCacheMib, serverArgs } from "./engine";
import { hostVariantProblem, sandboxProfile, stopRelay } from "./host-engine";
import { describeImage } from "./image";
import { download, listModels, modelDownloads, parseCatalog } from "./models";
import { LabStore } from "./state";

const ROOT = path.resolve(import.meta.dir, "../..");
const SCHEMAS = path.join(ROOT, "docs/requirements/keryx-closed-network/schemas");
const json = (file: string): any => JSON.parse(readFileSync(file, "utf8"));
const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function scratch(): string { const dir = mkdtempSync(path.join(tmpdir(), "keryx-lab-test-")); dirs.push(dir); return dir; }
const ok = (stdout = ""): ExecResult => ({ code: 0, stdout, stderr: "" });

describe("the network", () => {
  const good = { Driver: "bridge", Internal: true, EnableIPv6: false, Options: { "com.docker.network.bridge.gateway_mode_ipv4": "isolated" } };
  test("only an internal, isolated bridge without IPv6 passes", () => {
    expect(networkProblem([good])).toBeUndefined();
    expect(networkProblem([{ ...good, Internal: false }])).toContain("internal");
    expect(networkProblem([{ ...good, EnableIPv6: true }])).toContain("IPv6");
    expect(networkProblem([{ ...good, Options: {} }])).toContain("isolated");
    expect(networkProblem([{ ...good, Options: null }])).toContain("isolated");
    expect(networkProblem([{ ...good, Driver: "host" }])).toContain("bridge");
    expect(networkProblem([])).toBeDefined();
  });
  test("an engine without the isolated mode is refused before anything starts", async () => {
    const calls: string[] = [];
    const engine = (version: string): Docker => new Docker(async (_c, args) => { calls.push(args[0]!); return args[0] === "info" ? ok(JSON.stringify({ ServerVersion: version, OSType: "linux", MemTotal: 8e9, NCPU: 4 })) : ok("unix:///var/run/docker.sock\n"); });
    await expect(engine("27.5.1").engine()).rejects.toThrow("cannot isolate");
    expect(calls).toEqual(["info", "context"]);
    expect((await engine("29.1.0").engine()).cpus).toBe(4);
  });
  test("Docker on another computer is refused", async () => {
    const docker = new Docker(async (_c, args) => args[0] === "info" ? ok(JSON.stringify({ ServerVersion: "29.0.0", OSType: "linux" })) : ok("ssh://server\n"));
    await expect(docker.engine()).rejects.toThrow("another computer");
  });
  test("an old network with the same name but other settings is not used", async () => {
    const docker = new Docker(async () => ok(JSON.stringify([{ ...good, Options: {} }])));
    await expect(docker.createNetwork("demo")).rejects.toThrow("does not isolate");
  });
});

describe("commands", () => {
  test("a time limit ends the programs a command started, too", async () => {
    const started = Date.now();
    const out = await exec("sh", ["-c", "sleep 20 & wait"], { timeoutMs: 200 });
    expect(out.code).toBe(1);
    expect(Date.now() - started).toBeLessThan(5000);
  });
  test("an answer over the limit is a failure, not a short answer", async () => {
    const out = await exec("sh", ["-c", "head -c 20000000 /dev/zero"]);
    expect(out.code).toBe(1);
    expect(out.stderr).toContain("more than");
  });
  test("a helper container that fails is removed by its name", async () => {
    const calls: string[][] = [];
    const docker = new Docker(async (_c, args) => { calls.push([...args]); return { code: args[0] === "run" ? 1 : 0, stdout: "", stderr: "" }; });
    await docker.once(["image"]);
    expect(calls[1]).toEqual(["rm", "--force", calls[0]![calls[0]!.indexOf("--name") + 1]!]);
  });
});

test("containers run without privileges, and the gate offers no port and no socket", () => {
  const flags = hardening({ user: "1000:1000", memoryBytes: 1 }).join(" ");
  for (const part of ["--cap-drop ALL", "--security-opt no-new-privileges", "--read-only", "--memory 1", "--pids-limit", "--user 1000:1000"]) expect(flags).toContain(part);
  // Docker adds `noexec` by itself; only the containers that hold the project may start programs from /tmp.
  expect(flags).toContain("nodev,noexec,");
  expect(hardening({ user: "1", memoryBytes: 1, runTmp: true }).join(" ")).toContain("nodev,exec,");
  const gate = gateArgs("demo", "image").join(" ");
  expect(gate).toContain("--network keryx-lab-demo ");
  expect(gate).toContain("-e HTTPS_PROXY= ");
  for (const part of ["docker.sock", "--privileged", "-p ", "--publish", "--volume", "-v "]) expect(gate).not.toContain(part);
});

test("a folder that an interrupted start left is not a lab", () => {
  const store = new LabStore(scratch());
  store.envDir("half");
  store.write({ schemaVersion: 1, name: "whole", project: "/p", base: "a".repeat(40), model: { id: "x", sha256: "s", contextTokens: 1 }, modelOn: "container", cacheMib: 1, memoryBytes: 1 });
  expect(store.names()).toEqual(["whole"]);
});

describe("the model server", () => {
  test("starts offline, behind a key file, without its own tools", () => {
    const args = serverArgs({ model: "/m", id: "x", contextTokens: 32768, host: "0.0.0.0", port: 8080, keyFile: "/k", cacheMib: 100 });
    expect(args).toContain("--offline");
    expect(args).toContain("--no-ui-mcp-proxy");
    expect(args).not.toContain("--tools");
    expect(args[args.indexOf("--api-key-file") + 1]).toBe("/k");
    expect(args[args.indexOf("--cache-ram") + 1]).toBe("100");
  });
  test("takes a part of the cores and only the memory that is left", () => {
    expect([1, 2, 4, 10].map(modelThreads)).toEqual([1, 2, 3, 6]);
    expect(promptCacheMib(5_000_000_000, 6_000_000_000)).toBe(0);
    expect(promptCacheMib(7_048_576_000, 6_000_000_000)).toBe(500);
    expect(promptCacheMib(90_000_000_000, 6_000_000_000)).toBe(4096);
  });
});

describe("the sandbox on the Mac", () => {
  const options = { engineDir: "/e", models: ["/m-1.gguf", "/m-2.gguf"], keyFile: "/k", port: 5000 };
  test("denies by default and has no way out", () => {
    const profile = sandboxProfile(options);
    expect(profile).toContain("(deny default)");
    expect(profile).toContain('(local tcp "localhost:5000")');
    expect(profile).toContain('(literal "/m-1.gguf") (literal "/m-2.gguf")');
    expect(profile).not.toContain("network-outbound");
    expect(profile).not.toContain("file-write");
    expect(profile.match(/allow process-exec[^\n]*/g)).toEqual(['allow process-exec (literal "/e/llama-server"))']);
  });
  test("a path cannot add rules", () => {
    expect(() => sandboxProfile({ ...options, models: ['/x") (allow default) ("'] })).toThrow("sandbox profile");
  });
  test("is offered only on a Mac with Apple silicon", () => {
    expect(hostVariantProblem("linux", "x64", () => true)).toContain("only on a Mac");
    expect(hostVariantProblem("darwin", "x64", () => true)).toContain("Apple silicon");
    expect(hostVariantProblem("darwin", "arm64", () => false)).toContain("missing");
    expect(hostVariantProblem("darwin", "arm64", () => true)).toBeUndefined();
  });
  test("a process that took over the recorded number is left alone", async () => {
    const store = new LabStore(scratch());
    const record = path.join(store.envDir("demo"), "relay.json");
    const child = Bun.spawn(["sleep", "30"]);
    try {
      writeFileSync(record, JSON.stringify({ schemaVersion: 1, port: 1, relay: { pid: child.pid, mark: "Mon Jan  1 00:00:00 2024 keryx lab relay" }, server: { pid: child.pid, mark: "Mon Jan  1 00:00:00 2024 llama-server" } }));
      await stopRelay(store, "demo");
      expect(child.killed).toBe(false);
      expect(child.exitCode).toBeNull();
      expect(existsSync(record)).toBe(false);
    } finally { child.kill(); }
  });
});

describe("the check", () => {
  test("a refused connection is an open path, and a path closed everywhere is not proven", () => {
    const control = parseProbes("a connected\nb blocked\nc connected\nd connected\n");
    const inside = parseProbes("a blocked\nb blocked\nc refused\nd error\n");
    expect(["a", "b", "c", "d", "missing"].map((id) => judge(id, control, inside))).toEqual(["blocked", "not-proven", "open", "failed", "failed"]);
  });
  test("the most open answer of several probes with one name wins", () => {
    expect(parseProbes("g blocked\ng refused\ng blocked\nnoise\ng whatever\n").get("g")).toBe("refused");
  });
  test("an empty list, an open path or a failed probe is a problem", () => {
    const check = (actual: LabCheck["actual"]): LabCheck => ({ id: "x", source: "keryx", expected: "blocked", actual });
    expect(reportResult([])).toBe("problems");
    expect(reportResult([check("blocked"), check("not-proven")])).toBe("ok");
    expect(reportResult([check("blocked"), check("open")])).toBe("problems");
    expect(reportResult([check("failed")])).toBe("problems");
  });
  test("the tool call must name the tool and its word", () => {
    const body = (name: string, args: string): string => JSON.stringify({ choices: [{ message: { tool_calls: [{ function: { name, arguments: args } }] } }], timings: { predicted_per_second: 12.34 } });
    expect(judgeToolCall(body("lab_echo", '{"word":"keryx"}'))).toEqual({ ok: true, tokensPerSecond: 12.3 });
    expect(judgeToolCall(body("lab_echo", '{"word":"other"}')).ok).toBe(false);
    expect(judgeToolCall(body("rm", '{"word":"keryx"}')).ok).toBe(false);
    expect(judgeToolCall('{"choices":[{"message":{"content":"lab_echo keryx"}}]}').ok).toBe(false);
    expect(judgeToolCall("").ok).toBe(false);
  });
  test("every id, source and word of the report is in its schema", () => {
    const schema = json(path.join(SCHEMAS, "lab-check.schema.json")).properties;
    const ids = schema.checks.items.properties.id.enum as string[];
    const report: LabReport = {
      schemaVersion: 1, result: "ok", closedMode: false, model: { id: "m", sha256: "0".repeat(64), contextTokens: 32768 },
      engine: { name: "llama.cpp", version: "b", location: "host", accelerator: "metal" },
      checks: ids.map((id) => ({ id, source: "keryx", expected: "blocked", actual: "blocked" })),
    };
    expect(Object.keys(report).sort()).toEqual(Object.keys(schema).sort());
    const text = formatReport(report).join("\n");
    // `network-check` comes with the closed mode of keryx.
    for (const id of ids.filter((name) => name !== "network-check")) expect(text).not.toContain(` ${id} `);
  });
});

describe("the model list", () => {
  const file = path.join(ROOT, "deploy/lab/models.json");
  test("is complete, pinned and has only fields of its schema", () => {
    const models = parseCatalog(json(file));
    expect(models.length).toBeGreaterThan(0);
    const allowed = Object.keys(json(path.join(SCHEMAS, "lab-models.schema.json")).properties.models.items.properties);
    for (const model of models) {
      expect(Object.keys(model).filter((key) => !allowed.includes(key))).toEqual([]);
      expect(model.url).toContain(`/resolve/${model.revision}/`);
      expect(model.license).toBeTruthy();
    }
    expect(new Set(models.map((model) => model.id)).size).toBe(models.length);
  });
  test("an entry without a fixed version or with a small context is refused", () => {
    const [first] = json(file).models;
    for (const change of [{ revision: "main" }, { url: first.url.replace("https", "http") }, { contextTokens: 4096 }, { sha256: "x" }, { memoryBytes: 0 }]) {
      expect(() => parseCatalog({ schemaVersion: 1, models: [{ ...first, ...change }] })).toThrow("broken entry");
    }
  });
  test("a model in parts gets the names llama.cpp looks for, and is there only when every part is", () => {
    const model = parseCatalog(json(file)).find((one) => one.parts !== undefined)!;
    const store = new LabStore(scratch());
    const files = modelDownloads(model, store);
    expect(files.map((one) => path.basename(one.target))).toEqual([1, 2, 3].map((part) => `${model.sha256}-0000${part}-of-00003.gguf`));
    expect(files.map((one) => one.item.sha256)).toEqual(model.parts!.map((part) => part.sha256));
    const installed = (): boolean | undefined => listModels([model], store)[0]!.installed;
    files.slice(1).forEach((one) => writeFileSync(one.target, "x"));
    expect(installed()).toBe(false);
    writeFileSync(files[0]!.target, "x");
    expect(installed()).toBe(true);
  });
  test("parts that do not agree with their entry are refused", () => {
    const entry = json(file).models.find((one: { parts?: unknown }) => one.parts !== undefined);
    const [first, second, third] = entry.parts;
    for (const parts of [[], [first], [second, first, third], [first, second], [first, second, { ...third, url: third.url.replace(entry.revision, "main") }], [first, second, { ...third, sha256: "x" }]]) {
      expect(() => parseCatalog({ schemaVersion: 1, models: [{ ...entry, parts }] })).toThrow("broken entry");
    }
  });
  test("says what fits", () => {
    const fits = listModels(parseCatalog(json(file)), new LabStore(scratch()), 7e9).filter((model) => model.fits).map((model) => model.id);
    expect(fits).toEqual(["qwen3-1.7b", "qwen3.5-4b"]);
  });
  test("gives a longer context where the memory allows it", () => {
    const pick = (budget?: number): unknown => { const model = listModels(parseCatalog(json(file)), new LabStore(scratch()), budget).find((one) => one.id === "qwen3.5-4b")!; return [model.contextTokens, model.memoryBytes, "larger" in model]; };
    const { contextTokens, memoryBytes, larger } = json(file).models.find((one: { id: string }) => one.id === "qwen3.5-4b");
    expect(pick()).toEqual([contextTokens, memoryBytes, false]);
    expect(pick(larger.memoryBytes - 1)).toEqual([contextTokens, memoryBytes, false]);
    expect(pick(larger.memoryBytes)).toEqual([larger.contextTokens, larger.memoryBytes, false]);
  });
});

test("a container that is already going away does not stop the clean-up", async () => {
  const says = (stderr: string): Docker => new Docker(async () => ({ code: 1, stdout: "", stderr }));
  await says("Error response from daemon: removal of container abc is already in progress").remove(["abc"]);
  await says("Error response from daemon: No such container: abc").remove(["abc"]);
  await expect(says("Error response from daemon: No such container: abc\nError response from daemon: permission denied").remove(["abc", "def"])).rejects.toThrow("permission denied");
});

describe("a download", () => {
  const sum = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"; // "abc"
  const item = { label: "model", url: "https://example.com/m", sizeBytes: 3, sha256: sum };
  const puts = (act: (part: string) => void, calls: string[][] = []): Docker => new Docker((async (_c, args) => {
    if (args[0] !== "run") return ok();
    calls.push([...args]);
    act(path.join(args[args.indexOf("-v") + 1]!.split(":")[0]!, "file.part"));
    return ok();
  }) as Exec);

  test("moves a file with the right sum, and shows the container one folder", async () => {
    const store = new LabStore(scratch());
    const calls: string[][] = [];
    await download(puts((part) => writeFileSync(part, "abc"), calls), store, "image", item, store.modelFile(sum));
    expect(readFileSync(store.modelFile(sum), "utf8")).toBe("abc");
    expect(calls[0]!.filter((arg) => arg === "-v")).toHaveLength(1);
    expect(calls[0]).toContain("--proto-redir");
    expect(calls[0]![calls[0]!.indexOf("-v") + 1]).not.toContain("models");
  });
  test("keeps the checked model when the new file is wrong", async () => {
    const store = new LabStore(scratch());
    writeFileSync(store.modelFile(sum), "abc");
    await expect(download(puts((part) => writeFileSync(part, "abd")), store, "image", item, store.modelFile(sum))).rejects.toThrow("not the expected file");
    expect(readFileSync(store.modelFile(sum), "utf8")).toBe("abc");
  });
  test("does not follow a link left in place of the file", async () => {
    const dir = scratch();
    const store = new LabStore(dir);
    const secret = path.join(dir, "secret");
    writeFileSync(secret, "abc");
    await expect(download(puts((part) => symlinkSync(secret, part)), store, "image", item, store.modelFile(sum))).rejects.toThrow("not the expected file");
    expect(existsSync(store.modelFile(sum))).toBe(false);
    expect(existsSync(secret)).toBe(true);
  });
  test("keeps the first part of a broken download", async () => {
    const store = new LabStore(scratch());
    const fails = new Docker(async (_c, args) => { if (args[0] !== "run") return ok(); writeFileSync(path.join(args[args.indexOf("-v") + 1]!.split(":")[0]!, "file.part"), "ab"); return { code: 18, stdout: "", stderr: "" }; });
    await expect(download(fails, store, "image", item, store.modelFile(sum))).rejects.toThrow("goes on from where it stopped");
    expect(readFileSync(path.join(store.incoming(sum), "file.part"), "utf8")).toBe("ab");
  });
  test("is refused when the disk has no room", async () => {
    const store = new LabStore(scratch());
    await expect(download(puts(() => {}), store, "image", { ...item, sizeBytes: 1e18 }, store.modelFile(sum))).rejects.toThrow("Not enough space");
  });
});

test("the image is named after its files, and the package ships what it is built from", () => {
  const root = scratch();
  const put = (file: string, text: string): void => { Bun.spawnSync(["mkdir", "-p", path.dirname(path.join(root, file))]); writeFileSync(path.join(root, file), text); };
  put("package.json", JSON.stringify({ files: ["dist", "deploy/lab", "!src/**/*.test.ts"] }));
  put("dist/cli-main.js", "1");
  put("dist/a.test.ts", "1");
  put("deploy/lab/Dockerfile", "FROM x");
  put("deploy/lab/probe.sh", "1");
  const before = describeImage(root);
  expect(before.files).toEqual(["dist/cli-main.js", "package.json"]);
  expect(describeImage(root).tag).toBe(before.tag);
  put("dist/cli-main.js", "2");
  expect(describeImage(root).tag).not.toBe(before.tag);
  expect(json(path.join(ROOT, "package.json")).files).toContain("deploy/lab");
});
