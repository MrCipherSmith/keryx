import { writeSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { makeProvider } from "../../harness/provider/make-provider";
import { loadShellConfig } from "../../lib/shell-config";
import { providerByName } from "../providers";
import { oauthEnvKeyFor } from "../../lib/oauth/grants";
import { accountApiKey, isFurtherAccount, providerEnvKeys, providerTypeOf } from "../../lib/provider-accounts";
import { furtherAccountCredential } from "../../lib/provider-account-rules";
import type { ReviewAgentAdapterRequest } from "../../review/agents/types";
import { createExternalBridgeClientFromEnv } from "../../review/agents/external-transport";
import { requestBudgetFile } from "../../review/request-budget";
import { reviewUsagePrefix } from "./keryx-general-usage";
import { runKeryxExternalWorker } from "./keryx-general-worker";

interface WorkerArgs { requestFile: string; configDir: string; provider: string; model: string }

function parseArgs(args: readonly string[]): WorkerArgs {
  const values = new Map<string, string>();
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    const value = args[index + 1];
    if (key === undefined || value === undefined || !["--request", "--config-dir", "--provider", "--model"].includes(key)) {
      throw new Error("invalid dedicated Review agents worker arguments");
    }
    values.set(key, value);
  }
  const requestFile = values.get("--request");
  const configDir = values.get("--config-dir");
  const provider = values.get("--provider");
  const model = values.get("--model");
  if ([requestFile, configDir, provider, model].some((value) => value === undefined || value.trim() === "")) {
    throw new Error("incomplete dedicated Review agents worker arguments");
  }
  return { requestFile: requestFile!, configDir: configDir!, provider: provider!, model: model! };
}

function parseRequest(text: string, signal: AbortSignal): ReviewAgentAdapterRequest {
  const value: unknown = JSON.parse(text);
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error("invalid external general request");
  if (typeof Reflect.get(value, "dispatchId") !== "string" || typeof Reflect.get(value, "task") !== "string") {
    throw new Error("invalid external general request");
  }
  return { ...(value as Omit<ReviewAgentAdapterRequest, "signal">), signal };
}

/** The one credential a provider id hands to the worker: its env key, the value, and where the value is stored. */
export interface ScopedProviderCredential {
  readonly envKey: string;
  readonly value: string;
  /** `"api-key"`: a saved key (the account's own record, or `apiKeys`); `"grant"`: the access token of an OAuth grant. */
  readonly source: "api-key" | "grant";
}

/**
 * Only the selected provider's bearer enters the dedicated worker runtime. A
 * further account (`deepseek-2`) hands over its OWN key or grant under its
 * type's env key, never the first account's. The one decision of which stored
 * credential that is, and whether it is a grant: the host's preflight reads
 * `source` from here instead of deciding again.
 */
export function scopedProviderCredential(provider: string, configDir: string): ScopedProviderCredential | undefined {
  const type = providerTypeOf(provider, configDir);
  if (type === "openai-codex" || type === "ollama") return undefined;
  const saved = loadShellConfig(configDir);
  const envKey = providerByName(provider, configDir)?.envKey ?? providerEnvKeys(type)[0];
  if (envKey === undefined) return undefined;
  if (isFurtherAccount(provider, configDir)) {
    // The account's own key or access token only, never the first account's.
    const own = furtherAccountCredential(provider, configDir);
    if (own === undefined) return undefined;
    return { envKey, value: own, source: accountApiKey(provider, configDir) !== undefined ? "api-key" : "grant" };
  }
  const apiKey = saved.apiKeys?.[envKey];
  if (typeof apiKey === "string" && apiKey.length > 0) return { envKey, value: apiKey, source: "api-key" };
  if (oauthEnvKeyFor(provider) === envKey) {
    const access = saved.oauthGrants?.[provider]?.access;
    if (typeof access === "string" && access.length > 0) return { envKey, value: access, source: "grant" };
  }
  return undefined;
}

/** {@link scopedProviderCredential} as the env-key map the worker's provider factory takes. */
export function scopedProviderCredentials(provider: string, configDir: string): Record<string, string> {
  const credential = scopedProviderCredential(provider, configDir);
  return credential === undefined ? {} : { [credential.envKey]: credential.value };
}

export async function runKeryxExternalWorkerEntry(
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>> = process.env,
): Promise<void> {
  const parsed = parseArgs(args);
  const abort = new AbortController();
  const onTerm = (): void => abort.abort(new Error("external general process stopped"));
  process.on("SIGTERM", onTerm);
  try {
    const request = parseRequest(await readFile(parsed.requestFile, "utf8"), abort.signal);
    const saved = loadShellConfig(parsed.configDir);
    const credentials = scopedProviderCredentials(parsed.provider, parsed.configDir);
    const provider = makeProvider(parsed.provider, parsed.model, {
      fetch: globalThis.fetch,
      configDir: parsed.configDir,
      ...(providerTypeOf(parsed.provider, parsed.configDir) === "openai-codex" ? {} : { credentials }),
      ...(saved.provider === parsed.provider && saved.baseUrl !== undefined ? { baseUrl: saved.baseUrl } : {}),
    });
    if (["fake", "fake-provider"].includes(provider.describe().descriptor.providerId)) {
      throw new Error("configured provider is not authorized");
    }
    const { client } = createExternalBridgeClientFromEnv(env);
    const budgetFile = requestBudgetFile(env);
    const result = await runKeryxExternalWorker({
      request, provider, providerId: parsed.provider, modelId: parsed.model, bridge: client, signal: abort.signal,
      ...(budgetFile && { budgetFile }),
      observeRequest: (number, usage) => {
        writeSync(1, `${reviewUsagePrefix}${JSON.stringify({ number, usage })}\n`);
      },
    });
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } finally {
    process.off("SIGTERM", onTerm);
  }
}

if (import.meta.main) {
  runKeryxExternalWorkerEntry(process.argv.slice(2)).catch(() => {
    console.error("dedicated Review agents external worker failed");
    process.exitCode = 1;
  });
}
