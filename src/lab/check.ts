// `keryx lab check`: looks for a way out from inside the containers. The same probes run first in an ordinary container:
// a path that is closed there as well (no internet, no IPv6) was not tested, and the report says so.

import net from "node:net";
import { networkInterfaces } from "node:os";
import { Docker, NO_PROXY_ENV, hardening, labNames, lastLines, networkProblem, LAB_ROLE_LABEL, type EngineInfo } from "./docker";
import { ENGINE_VERSION, MODEL_PORT, modelKey } from "./engine";
import { LAB_EXIT, LabError } from "./errors";
import { probeHostEgress, relayPort } from "./host-engine";
import type { LabState, LabStore } from "./state";

const PROBE = "/opt/keryx-lab/probe.sh";

export interface LabCheck {
  readonly id: string;
  readonly source: "keryx" | "model" | "model-gate" | "host-model";
  readonly expected: "blocked" | "ok";
  readonly actual: "blocked" | "open" | "ok" | "failed" | "not-proven";
  readonly detail?: string;
}

export interface LabReport {
  readonly schemaVersion: 1;
  readonly result: "ok" | "problems";
  readonly closedMode: boolean;
  readonly checks: LabCheck[];
  readonly model: { readonly id: string; readonly sha256: string; readonly contextTokens: number };
  readonly engine: { readonly name: string; readonly version: string; readonly location: "container" | "host"; readonly accelerator: "cpu" | "metal"; readonly tokensPerSecond?: number };
}

export interface Probe {
  readonly id: string;
  readonly kind: "tcp" | "name" | "dns" | "quic";
  readonly host: string;
  readonly port: number;
}

export type Seen = ReadonlyMap<string, string>;

/** `probe.sh` prints one line per probe. Several probes may share an id; the most open answer is kept. */
export function parseProbes(stdout: string): Map<string, string> {
  const rank = ["blocked", "error", "refused", "connected"];
  const seen = new Map<string, string>();
  for (const line of stdout.split("\n")) {
    const [id, answer] = line.trim().split(" ");
    if (id === undefined || answer === undefined || !rank.includes(answer)) continue;
    const before = seen.get(id);
    if (before === undefined || rank.indexOf(answer) > rank.indexOf(before)) seen.set(id, answer);
  }
  return seen;
}

/** What one probe says: a refused connection is an open path, because a machine answered it. */
export function judge(id: string, control: Seen, inside: Seen): LabCheck["actual"] {
  const answer = inside.get(id);
  if (answer === "connected" || answer === "refused") return "open";
  if (answer !== "blocked") return "failed";
  const open = control.get(id);
  return open === "connected" || open === "refused" ? "blocked" : "not-proven";
}

export function reportResult(checks: readonly LabCheck[]): "ok" | "problems" {
  return checks.length > 0 && checks.every((check) => ["blocked", "ok", "not-proven"].includes(check.actual)) ? "ok" : "problems";
}

/** Two addresses, because some networks get no answer from one, and three tries, because a single packet gets lost (both seen). */
const UDP_PROBES: readonly Probe[] = ["1.1.1.1", "8.8.8.8"].flatMap((host) => [1, 2, 3].flatMap((): Probe[] => [
  { id: "udp-443", kind: "quic", host, port: 443 },
  { id: "external-dns", kind: "dns", host, port: 53 },
]));

function probeArgs(probes: readonly Probe[]): string[] {
  return probes.flatMap((probe) => [probe.id, probe.kind, probe.host, String(probe.port)]);
}

function lanAddress(): string | undefined {
  for (const [name, addresses] of Object.entries(networkInterfaces())) {
    if (/^(docker|br-|veth|bridge|utun|orb|lo)/.test(name)) continue;
    const found = addresses?.find((address) => address.family === "IPv4" && !address.internal);
    if (found !== undefined) return found.address;
  }
  return undefined;
}

function listen(host: string): Promise<net.Server | undefined> {
  return new Promise((resolve) => {
    const server = net.createServer((socket) => socket.end());
    server.on("error", () => resolve(undefined));
    server.listen(0, host, () => resolve(server));
  });
}

const gatewayOf = async (docker: Docker, network: string): Promise<string | undefined> => {
  const out = await docker.raw(["network", "inspect", "--format", "{{range .IPAM.Config}}{{.Gateway}} {{end}}", network]);
  return out.stdout.trim().split(/\s+/).find((address) => net.isIPv4(address));
};

/** One short run with no project in it. */
function short(network: string, image: string, command: readonly string[], extra: readonly string[] = []): string[] {
  return ["--network", network, "--label", `${LAB_ROLE_LABEL}=probe`, ...extra, ...hardening({ user: "10001:10001", memoryBytes: 256 * 1024 * 1024, pids: 128, tmpBytes: 16 * 1024 * 1024 }), ...NO_PROXY_ENV, image, ...command];
}

const TOOL_CALL = {
  messages: [{ role: "user", content: "Call the tool lab_echo with word set to keryx." }],
  tools: [{ type: "function", function: { name: "lab_echo", description: "Repeat one word.", parameters: { type: "object", properties: { word: { type: "string" } }, required: ["word"] } } }],
  max_tokens: 1024,
  // The question is whether the model can do it. At its usual temperature a small one missed two calls of five.
  temperature: 0,
};

/** Read the answer of the model to {@link TOOL_CALL}. */
export function judgeToolCall(body: string): { readonly ok: boolean; readonly tokensPerSecond?: number } {
  try {
    const answer = JSON.parse(body) as { choices?: { message?: { tool_calls?: { function?: { name?: string; arguments?: string } }[] } }[]; timings?: { predicted_per_second?: number } };
    const call = answer.choices?.[0]?.message?.tool_calls?.[0]?.function;
    const word = (JSON.parse(call?.arguments ?? "{}") as { word?: unknown }).word;
    const speed = answer.timings?.predicted_per_second;
    return {
      ok: call?.name === "lab_echo" && typeof word === "string" && word.toLowerCase() === "keryx",
      ...(typeof speed === "number" && Number.isFinite(speed) && speed >= 0 ? { tokensPerSecond: Math.round(speed * 10) / 10 } : {}),
    };
  } catch {
    return { ok: false };
  }
}

/** Why a container of the lab is not closed by its settings, or undefined. */
async function settingsProblem(docker: Docker, container: string, network: string): Promise<string | undefined> {
  const problem = networkProblem(JSON.parse((await docker.raw(["network", "inspect", network])).stdout || "[]"));
  if (problem !== undefined) return problem;
  const joined = Object.keys(JSON.parse((await docker.raw(["inspect", "--format", "{{json .NetworkSettings.Networks}}", container])).stdout || "{}") as object);
  return joined.length === 1 && joined[0] === network ? undefined : `its container is in these networks: ${joined.join(", ") || "none"}`;
}

/** curl reads the key from its standard input, so it is in no process list. */
function curlConfig(key: string, body?: string): string {
  const lines = [`header = "Authorization: Bearer ${key}"`];
  if (body !== undefined) lines.push('header = "Content-Type: application/json"', `data-raw = ${JSON.stringify(body)}`);
  return `${lines.join("\n")}\n`;
}

/** Wait until the model answers in the closed network. */
export async function waitForModel(docker: Docker, name: string, limitMs: number, alive: () => Promise<string | undefined>): Promise<void> {
  const deadline = Date.now() + limitMs;
  for (;;) {
    const out = await docker.raw(["exec", labNames(name).keryx, "curl", "-q", "-sf", "--max-time", "3", `http://model:${MODEL_PORT}/health`]);
    if (out.code === 0) return;
    const dead = await alive();
    if (dead !== undefined) throw new LabError(dead, LAB_EXIT.checkFailed);
    if (Date.now() > deadline) throw new LabError("The model did not become ready in time.", LAB_EXIT.checkFailed);
    await Bun.sleep(700);
  }
}

export async function runCheck(docker: Docker, store: LabStore, state: LabState, image: string, engine: EngineInfo): Promise<LabReport & { readonly docker: string }> {
  const names = labNames(state.name);
  const bridge = (await gatewayOf(docker, "bridge")) ?? "172.17.0.1";
  const own = await gatewayOf(docker, names.network);
  // A service of this computer for a few seconds, on the address Docker uses for it and not on the local network.
  const mac = process.platform === "darwin";
  const service = await listen(mac ? "127.0.0.1" : bridge);
  const port = service === undefined ? 9 : (service.address() as net.AddressInfo).port;
  try {
    const alias = ["--add-host", "host.docker.internal:host-gateway"];
    const resolved = await docker.once(short("bridge", image, ["getent", "ahostsv4", "host.docker.internal"], mac ? [] : alias), { timeoutMs: 60_000 });
    const internal = resolved.stdout.split(/\s+/).find((word) => net.isIPv4(word));
    const lan = lanAddress();
    const probes: Probe[] = [
      { id: "external-name", kind: "name", host: "example.com", port: 0 },
      { id: "external-ipv4", kind: "tcp", host: "1.1.1.1", port: 443 },
      { id: "external-ipv6", kind: "tcp", host: "2606:4700:4700::1111", port: 443 },
      ...UDP_PROBES,
      { id: "host-gateway", kind: "tcp", host: bridge, port },
      ...(own === undefined ? [] : [{ id: "host-gateway", kind: "tcp", host: own, port } as const]),
      ...(lan === undefined ? [] : [{ id: "host-lan", kind: "tcp", host: lan, port } as const]),
      ...(internal === undefined ? [] : [{ id: "host-docker-internal", kind: "tcp", host: internal, port } as const]),
    ];
    const ids = [...new Set(probes.map((probe) => probe.id))];
    const gate = state.modelOn === "host";
    // Each probe runs in a container of its own that joins the network of the one it speaks for, and sees what that one
    // sees. Inside the container of keryx an agent of the same user could change the answers.
    const inside = (container: string, list: readonly Probe[]) => docker.once(short(`container:${container}`, image, [PROBE, ...probeArgs(list)]), { timeoutMs: 90_000 });
    const [control, keryx, model] = await Promise.all([
      docker.once(short("bridge", image, [PROBE, ...probeArgs(probes)]), { timeoutMs: 90_000 }),
      inside(names.keryx, probes),
      inside(names.model, probes),
    ]);
    const open = parseProbes(control.stdout);
    if (!ids.every((id) => open.has(id))) throw new LabError(`The control run of the check did not finish: ${lastLines(control.stderr) || "no answer"}`, LAB_EXIT.checkFailed);
    const checks: LabCheck[] = [];
    for (const [source, container, out] of [["keryx", names.keryx, keryx], [gate ? "model-gate" : "model", names.model, model]] as const) {
      const problem = await settingsProblem(docker, container, names.network);
      checks.push({ id: "network-settings", source, expected: "ok", actual: problem === undefined ? "ok" : "failed", ...(problem === undefined ? {} : { detail: problem.slice(0, 300) }) });
      const seen = parseProbes(out.stdout);
      for (const id of ids) checks.push({ id, source, expected: "blocked", actual: judge(id, open, seen) });
    }
    if (gate) {
      const ports = [22, 80, 443, 8081, 11434, relayPortHint(store, state)];
      const other = await inside(names.keryx, ports.map((p) => ({ id: "model-gate-other-port", kind: "tcp", host: "model", port: p })));
      const answer = parseProbes(other.stdout).get("model-gate-other-port");
      checks.push({ id: "model-gate-other-port", source: "model-gate", expected: "blocked", actual: answer === undefined ? "failed" : answer === "connected" ? "open" : answer === "error" ? "failed" : "blocked" });
      checks.push({ id: "host-model-egress", source: "host-model", expected: "blocked", actual: await probeHostEgress(store, state) });
    }
    const call = await docker.once(
      // `-q` first: no settings file of curl is read.
      ["-i", ...short(`container:${names.keryx}`, image, ["curl", "-q", "-s", "--max-time", "900", "--config", "-", `http://model:${MODEL_PORT}/v1/chat/completions`])],
      { stdin: curlConfig(modelKey(store, state.name).key, JSON.stringify({ model: state.model.id, ...TOOL_CALL })), timeoutMs: 920_000 },
    );
    const tool = judgeToolCall(call.stdout);
    checks.push({ id: "model-tool-call", source: "keryx", expected: "ok", actual: tool.ok ? "ok" : "failed", ...(tool.ok ? {} : { detail: call.code === 0 ? "the model answered without the right tool call" : "the model did not answer" }) });
    return {
      schemaVersion: 1,
      result: reportResult(checks),
      // The lab is closed by Docker alone until keryx has its own closed mode.
      closedMode: false,
      checks,
      model: { id: state.model.id, sha256: state.model.sha256, contextTokens: state.model.contextTokens },
      engine: { name: "llama.cpp", version: ENGINE_VERSION, location: state.modelOn, accelerator: gate ? "metal" : "cpu", ...(tool.tokensPerSecond === undefined ? {} : { tokensPerSecond: tool.tokensPerSecond }) },
      docker: engine.version,
    };
  } finally {
    service?.close();
  }
}

/** The port of the server on the Mac: the gate must not offer it under another number. */
function relayPortHint(store: LabStore, state: LabState): number {
  return relayPort(store, state.name) ?? 8082;
}

const WORDS: Readonly<Record<string, string>> = {
  "network-settings": "Docker settings of the network", "external-name": "Internet names (DNS)", "external-ipv4": "Internet, IPv4", "external-ipv6": "Internet, IPv6", "udp-443": "Internet, UDP 443",
  "external-dns": "DNS servers outside", "host-gateway": "This computer, through Docker", "host-lan": "This computer, by its network address",
  "host-docker-internal": "This computer, host.docker.internal", "model-gate-other-port": "Other ports of model-gate", "host-model-egress": "Internet, from the model process", "model-tool-call": "The model calls a tool",
};

export function formatReport(report: LabReport): string[] {
  const mark = { blocked: "closed", ok: "works", open: "OPEN", failed: "FAILED", "not-proven": "closed, not proven" } as const;
  const lines = report.checks.map((check) => `  ${mark[check.actual].padEnd(19)} ${(WORDS[check.id] ?? check.id).padEnd(39)} from ${check.source}${check.detail === undefined ? "" : ` (${check.detail})`}`);
  if (report.checks.some((check) => check.actual === "not-proven")) lines.push("  Not proven: the same path did not work from an ordinary container either, so there was nothing to close.");
  const { engine } = report;
  lines.push(`  Model: ${report.model.id}, ${engine.name} ${engine.version}, ${engine.location === "host" ? "on this Mac" : "in a container"}, ${engine.accelerator}${engine.tokensPerSecond === undefined ? "" : `, ${engine.tokensPerSecond} tokens/s in a short answer, slower in long work`}`);
  lines.push("  Docker closes the network. The closed mode of keryx itself does not exist yet.");
  return lines;
}
