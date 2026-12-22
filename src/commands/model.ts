// `keryx model` — the capability profile of one model (ADR-0001, flow P5).
//
//   keryx model show <provider>/<model> [--json]
//       The resolved profile, every field with its source. Reads disk only.
//   keryx model probe <provider>/<model> [--json] [--no-save]
//       Measures an OpenAI-compatible model on the wire and stores what it
//       measured with source `measured` (a `/models` window as `reported`).
//       Spends real tokens, so it runs only when typed (owner decision 3).
import type { CapabilityField, CapabilityFieldPath, ModelCapabilityProfile, PartialCapabilities } from "../harness/routing/model-capability";
import { loadModelCapabilityProfile } from "../harness/routing/model-capability-resolve";
import { setModelCapabilityField, type ModelCapabilityUpdate } from "../harness/routing/model-profile";
import { isLoopbackHost, isPrivateEgressHost, isPrivateLanHost } from "../harness/mutation/guard";
import { rejectUnknownFlags } from "../lib/args";
import { accountCredentialEnv } from "../lib/provider-accounts";
import { envWithSavedApiKeys } from "../lib/shell-config";
import { formatCapabilityField, isProbeableProvider } from "./model-probe-hint";
import { formatModelProbeReport, ModelProbeError, runModelProbe, type ModelProbeReport, type ProbeTarget } from "./model-probe";
import { DEFAULT_CHAT_PATH, DEFAULT_MODELS_PATH, providerApiKey, providerByName, resolveProviderBaseUrl } from "./providers";

export interface ModelCommandDeps {
  /** Per-user config dir (tests); default = the real one. */
  readonly configDir?: string;
  readonly fetch?: typeof fetch;
  readonly env?: Record<string, string | undefined>;
  readonly now?: () => number;
  readonly nonce?: () => string;
  readonly timeoutMs?: number;
}

const USAGE = [
  "Usage: keryx model <subcommand>",
  "",
  "  keryx model show <provider>/<model> [--json]",
  "                              The resolved capability profile: every field, its value and its source.",
  "  keryx model probe <provider>/<model> [--json] [--no-save]",
  "                              Measure an OpenAI-compatible model on the wire: effort values accepted, cache reads on a",
  "                              repeated request, unknown-field handling, Chat Completions and Responses availability.",
  "                              Stores what it measured with source \"measured\". Sends about a dozen short requests",
  "                              (real tokens); runs only when you type it.",
].join("\n");

export function printModelHelp(): void {
  console.log(USAGE);
}

function fail(message: string): void {
  console.error(message);
  process.exitCode = 1;
}

function parseTarget(raw: string | undefined): { providerId: string; modelId: string } | undefined {
  if (raw === undefined || raw.startsWith("--")) return undefined;
  const slash = raw.indexOf("/");
  if (slash <= 0 || slash === raw.length - 1) return undefined;
  return { providerId: raw.slice(0, slash), modelId: raw.slice(slash + 1) };
}

// --- show -------------------------------------------------------------------------

/** Every field of a resolved profile as `[path, field]`, in schema order. */
export function profileFields(profile: ModelCapabilityProfile): [CapabilityFieldPath, CapabilityField<unknown>][] {
  return [
    ["api", profile.api],
    ["context.window", profile.context.window],
    ["context.maxOutput", profile.context.maxOutput],
    ["context.compactAt", profile.context.compactAt],
    ["reasoning.levels", profile.reasoning.levels],
    ["reasoning.defaultEffort", profile.reasoning.defaultEffort],
    ["reasoning.clamp", profile.reasoning.clamp],
    ["reasoning.wire", profile.reasoning.wire],
    ["reasoning.replay", profile.reasoning.replay],
    ["cache.mode", profile.cache.mode],
    ["cache.keyTransport", profile.cache.keyTransport],
    ["cache.readRatio", profile.cache.readRatio],
    ["cache.writeRatio", profile.cache.writeRatio],
    ["cache.rewriteReadRatio", profile.cache.rewriteReadRatio],
    ["price.input", profile.price.input],
    ["price.output", profile.price.output],
    ["quirks", profile.quirks],
  ];
}

function runShow(args: string[], deps: ModelCommandDeps): void {
  rejectUnknownFlags(args.slice(1), ["--json"], "model show");
  const target = parseTarget(args[0]);
  if (target === undefined) {
    fail("Usage: keryx model show <provider>/<model> [--json]");
    return;
  }
  const profile = loadModelCapabilityProfile(target.providerId, target.modelId, deps.configDir !== undefined ? { dir: deps.configDir } : {});
  if (args.includes("--json")) {
    console.log(JSON.stringify(profile, null, 2));
    return;
  }
  console.log(`# ${target.providerId}/${target.modelId}`);
  const fields = profileFields(profile);
  const width = fields.reduce((max, [path]) => Math.max(max, path.length), 0);
  for (const [path, field] of fields) {
    const pattern = field.source === "curated" && field.pattern !== undefined ? `, ${field.pattern}` : "";
    const shown = formatCapabilityField(field);
    console.log(`${path.padEnd(width)}  ${pattern.length > 0 ? shown.replace(/\)$/, `${pattern})`) : shown}`);
  }
}

// --- probe ------------------------------------------------------------------------

/** The endpoint to probe, or why the provider cannot be probed. */
export function resolveProbeTarget(
  providerId: string,
  modelId: string,
  deps: ModelCommandDeps,
): { readonly target: ProbeTarget } | { readonly error: string } {
  const dir = deps.configDir;
  const baseEnv = deps.env ?? process.env;
  if (!isProbeableProvider(providerId, dir)) {
    return { error: `${providerId} has no OpenAI-compatible endpoint keryx can probe (it uses its own adapter, or is not configured).` };
  }
  const compat = providerByName(providerId, dir, baseEnv);
  if (compat === undefined) return { error: `${providerId} is not a configured provider.` };
  const env = accountCredentialEnv(providerId, envWithSavedApiKeys(baseEnv, dir), dir);
  const baseUrl = resolveProviderBaseUrl(compat, env);
  let host: string;
  try {
    host = new URL(baseUrl).hostname;
  } catch {
    return { error: `${providerId}'s endpoint ${JSON.stringify(baseUrl)} is not a URL.` };
  }
  // The compat engine's egress rule: a private, loopback, link-local or metadata
  // host only with the provider's own opt-in, loopback and private LAN apart.
  const permitted =
    !isPrivateEgressHost(host) ||
    (compat.allowLoopback === true && isLoopbackHost(host)) ||
    (compat.allowPrivateLan === true && isPrivateLanHost(host));
  if (!permitted) return { error: `egress to a private/loopback/link-local/metadata host is denied: ${host}` };
  const apiKey = providerApiKey(compat, env) ?? compat.apiKey;
  if (compat.requiresApiKey !== false && (apiKey === undefined || apiKey.length === 0)) {
    return { error: `No API key for ${providerId}${compat.envKey !== undefined ? ` (set ${compat.envKey} or connect it with /connect)` : ""}.` };
  }
  return {
    target: {
      modelId,
      baseUrl,
      chatPath: compat.chatPath ?? DEFAULT_CHAT_PATH,
      modelsPath: compat.modelsPath ?? DEFAULT_MODELS_PATH,
      ...(apiKey !== undefined && apiKey.length > 0 ? { apiKey } : {}),
    },
  };
}

interface StoredLine {
  readonly path: CapabilityFieldPath;
  readonly value: unknown;
  readonly source: "measured" | "reported";
  /** False when a higher-ranked stored value (an operator's) kept its place. */
  readonly stored: boolean;
}

async function storeResults(providerId: string, modelId: string, report: ModelProbeReport, deps: ModelCommandDeps): Promise<StoredLine[]> {
  const lines: StoredLine[] = [];
  const write = async (values: PartialCapabilities, source: "measured" | "reported"): Promise<void> => {
    for (const [path, value] of Object.entries(values) as [CapabilityFieldPath, unknown][]) {
      const update = { path, value, source } as ModelCapabilityUpdate;
      const profile = await setModelCapabilityField(providerId, modelId, update, deps.configDir, deps.now);
      const kept = profile.capabilities?.[path];
      lines.push({ path, value, source, stored: kept !== undefined && kept.source === source && JSON.stringify(kept.value) === JSON.stringify(value) });
    }
  };
  await write(report.measured, "measured");
  await write(report.reported, "reported");
  return lines;
}

async function runProbe(args: string[], deps: ModelCommandDeps): Promise<void> {
  rejectUnknownFlags(args.slice(1), ["--json", "--no-save"], "model probe");
  const parsed = parseTarget(args[0]);
  if (parsed === undefined) {
    fail("Usage: keryx model probe <provider>/<model> [--json] [--no-save]");
    return;
  }
  const json = args.includes("--json");
  const save = !args.includes("--no-save");
  const resolved = resolveProbeTarget(parsed.providerId, parsed.modelId, deps);
  if ("error" in resolved) {
    fail(`model probe: ${resolved.error}`);
    return;
  }
  const { target } = resolved;
  if (!json) {
    console.log(`Probing ${parsed.providerId}/${parsed.modelId} at ${target.baseUrl} (about a dozen short requests, real tokens).`);
  }
  let report: ModelProbeReport;
  try {
    report = await runModelProbe(target, {
      fetch: deps.fetch ?? globalThis.fetch,
      ...(deps.nonce !== undefined ? { nonce: deps.nonce } : {}),
      ...(deps.timeoutMs !== undefined ? { timeoutMs: deps.timeoutMs } : {}),
      ...(json ? {} : { onStep: (line: string) => console.log(`  ${line}`) }),
    });
  } catch (error) {
    if (error instanceof ModelProbeError) {
      fail(`model probe: ${error.message}`);
      return;
    }
    throw error;
  }
  const stored = save ? await storeResults(parsed.providerId, parsed.modelId, report, deps) : [];
  if (json) {
    console.log(JSON.stringify({ provider: parsed.providerId, model: parsed.modelId, report, saved: save, stored }, null, 2));
    return;
  }
  console.log("");
  for (const line of formatModelProbeReport(report)) console.log(line);
  console.log("");
  if (!save) {
    console.log("Not saved (--no-save).");
    return;
  }
  if (stored.length === 0) {
    console.log("Nothing conclusive to store.");
    return;
  }
  console.log("Stored in model-profiles.json:");
  for (const line of stored) {
    const value = typeof line.value === "object" ? JSON.stringify(line.value) : String(line.value);
    console.log(`  ${line.path} = ${value} (${line.source})${line.stored ? "" : " — not applied: an operator value takes precedence"}`);
  }
  console.log(`See the result: keryx model show ${parsed.providerId}/${parsed.modelId}`);
}

export async function modelCommand(args: string[], deps: ModelCommandDeps = {}): Promise<void> {
  const sub = args[0];
  if (sub === undefined || sub === "--help" || sub === "-h") {
    printModelHelp();
    return;
  }
  if (sub === "show") {
    runShow(args.slice(1), deps);
    return;
  }
  if (sub === "probe") {
    await runProbe(args.slice(1), deps);
    return;
  }
  fail(`Unknown model command: ${sub}`);
  printModelHelp();
}
