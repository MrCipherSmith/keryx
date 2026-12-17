// Shared spawn preparation for foreground and background agent-shell commands.
// Keep this below the tool layer: both callers must receive the same saved
// credentials, sandbox posture, restricted-network proxy, and fail-closed
// sandbox-launcher behaviour.

import { realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { defaultSandboxProfile } from "./sandbox/profile";
import type { SandboxProfile } from "./sandbox/profile";
import { detectSandboxLauncher } from "./sandbox/detect";
import type { DetectOptions } from "./sandbox/detect";
import { wrapWithSandbox } from "./sandbox/wrap";
import { setupNetworkRun } from "./sandbox/network-run";
import type { MaskedCredential } from "./sandbox/network-run";
import {
  buildDefaultMaskProviders,
  resolveAllowedDomains,
  resolveMasksFromSandboxEnv,
} from "./sandbox/mask-resolve";
import { OPENAI_COMPAT_PROVIDERS } from "../../lib/provider-registry";
import { loadSandboxDefaults } from "../../lib/sandbox-config";
import { prepareProjectGithubShell } from "../../review/project-github-shell";

export type ShellSandboxMode = "off" | "workspace" | "strict";

export interface SandboxSpawnPlan {
  spawnArgs: string[];
  env: Record<string, string>;
  netClose: () => Promise<void>;
}

export function resolveShellSandboxMode(
  env: Record<string, string | undefined>,
  sandboxConfigDir?: string,
): ShellSandboxMode {
  if (env.KERYX_DANGEROUSLY_DISABLE_SANDBOX === "1") return "off";
  const envRaw = env.KERYX_SANDBOX_SHELL;
  let raw: string;
  if (envRaw !== undefined && envRaw.trim().length > 0) {
    raw = envRaw.toLowerCase();
  } else {
    const configured = loadSandboxDefaults(sandboxConfigDir).shell;
    raw = typeof configured === "string" ? configured.toLowerCase() : "";
  }
  if (raw === "strict") return "strict";
  if (raw === "workspace" || raw === "1" || raw === "on") return "workspace";
  return "off";
}

function canonical(p: string): string {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

function rootsFromEnv(name: string, env: Record<string, string | undefined>): string[] {
  const raw = env[name];
  if (!raw) return [];
  return raw
    .split(",")
    .map((p) => p.trim())
    .filter((p) => p.length > 0)
    .map((p) => canonical(p.startsWith("~/") ? p.replace(/^~/, homedir()) : p));
}

function extraWritableRoots(env: Record<string, string | undefined>): string[] {
  return rootsFromEnv("KERYX_SANDBOX_ALLOW_WRITE", env);
}

export function extraReadDenyRoots(env: Record<string, string | undefined>): string[] {
  return rootsFromEnv("KERYX_SANDBOX_READ_DENY", env);
}

/**
 * The profile a sandboxed `shell_exec` runs under, from an explicit env: configured allowed domains
 * make it `restricted` in every mode, else `strict` is network-off and `workspace` network-on.
 * Exported so the mode matrix can be pinned without touching `process.env` or starting a proxy.
 */
export function shellSandboxProfile(
  root: string,
  mode: Exclude<ShellSandboxMode, "off">,
  env: Record<string, string | undefined>,
): SandboxProfile {
  const base = defaultSandboxProfile(canonical(root), canonical(tmpdir()), canonical(homedir()));
  const writableRoots = [...base.writableRoots, ...extraWritableRoots(env)];
  const readDenyList = [...base.readDenyList, ...extraReadDenyRoots(env)];
  const domains = resolveAllowedDomains(env, root);
  if (domains.length > 0) {
    return { ...base, writableRoots, readDenyList, network: "restricted", allowedDomains: domains };
  }
  return { ...base, writableRoots, readDenyList, network: mode === "strict" ? "off" : "on" };
}

export function resolveShellRestrictedMasks(
  env: Record<string, string | undefined>,
  sandboxConfigDir?: string,
  projectRoot?: string,
):
  | { ok: true; masks: MaskedCredential[]; tlsTerminate: boolean }
  | { ok: false; reason: string } {
  const result = resolveMasksFromSandboxEnv({
    env,
    providers: buildDefaultMaskProviders(OPENAI_COMPAT_PROVIDERS),
    ...(sandboxConfigDir === undefined ? {} : { sandboxConfigDir }),
    ...(projectRoot === undefined ? {} : { projectRoot }),
  });
  if (!result.ok) return { ok: false, reason: result.reason };
  return {
    ok: true,
    masks: result.resolution.masks.map((mask) => ({
      name: mask.name,
      realValue: env[mask.name] ?? "",
      injectHosts: mask.injectHosts,
    })),
    tlsTerminate: result.resolution.tlsTerminate,
  };
}

/**
 * The environment a `shell_exec` command starts from (K-015).
 *
 * This used to load every provider key saved in `auth.json` into the env and hand
 * the lot to each command: an agent that ran `env` printed the operator's DeepSeek,
 * OpenRouter and xAI keys, none of which the session was using. A command now gets
 * the operator's own environment minus every credential keryx set from its saved
 * config. `KERYX_SHELL_PASS_SAVED_KEYS=1` restores the old behaviour for an operator
 * whose scripts rely on it. The restricted-network sandbox still injects the real
 * values at its proxy — see `resolveShellSpawn`.
 */
export async function resolveShellEnv(configDir?: string): Promise<Record<string, string>> {
  const { envWithSavedApiKeys, savedCredentialEnvKeys } = await import("../../lib/shell-config");
  const passSaved = process.env.KERYX_SHELL_PASS_SAVED_KEYS === "1";
  const source = passSaved ? envWithSavedApiKeys(process.env, configDir) : process.env;
  const withheld = passSaved ? new Set<string>() : savedCredentialEnvKeys();
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(source)) {
    if (typeof value === "string" && !withheld.has(key)) env[key] = value;
  }
  // Agent bus D-13: marks every `shell_exec` child (foreground and background
  // both come through here) so `keryx bus send|pause|resume` can refuse with
  // `use-agent-tool` instead of letting the agent route around its own tools.
  // A marker, not configuration. External-agent and MCP children never carry
  // it: their env builders sweep the whole `KERYX_` namespace.
  env.KERYX_TOOL_CALL = "1";
  return env;
}

export async function resolveShellSpawn(
  root: string,
  command: string,
  baseEnv: Record<string, string>,
  detectOpts?: DetectOptions,
): Promise<{ ok: true; plan: SandboxSpawnPlan } | { ok: false; error: string }> {
  let account;
  try {
    account = await prepareProjectGithubShell(root, baseEnv);
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : "Could not prepare the project's GitHub account." };
  }
  try {
    const result = await resolveShellSpawnWithEnv(root, command, account.env, detectOpts);
    if (!result.ok) {
      await account.close();
      return result;
    }
    const { netClose } = result.plan;
    return { ok: true, plan: { ...result.plan, netClose: async () => {
      try { await netClose(); }
      finally { await account.close(); }
    } } };
  } catch (error) {
    await account.close();
    throw error;
  }
}

async function resolveShellSpawnWithEnv(
  root: string,
  command: string,
  baseEnv: Record<string, string>,
  detectOpts?: DetectOptions,
): Promise<{ ok: true; plan: SandboxSpawnPlan } | { ok: false; error: string }> {
  const env = { ...baseEnv };
  const mode = resolveShellSandboxMode(process.env);
  if (mode === "off") {
    return { ok: true, plan: { spawnArgs: ["/bin/sh", "-c", command], env, netClose: async () => {} } };
  }

  let profile = shellSandboxProfile(root, mode, process.env);
  const launcher = detectSandboxLauncher(detectOpts);
  if (!launcher.available) {
    return {
      ok: false,
      error: `shell_exec: OS sandbox requested (KERYX_SANDBOX_SHELL=${mode}) but the launcher is unavailable (${launcher.reason ?? "unknown"}); failing closed. Install it or set KERYX_SANDBOX_SHELL=off.`,
    };
  }

  let netClose: () => Promise<void> = async () => {};
  if (profile.network === "restricted") {
    // The proxy injects a masked credential's real value per allowed host, so it
    // needs the saved keys the child's own env no longer carries (K-015).
    const { envWithSavedApiKeys } = await import("../../lib/shell-config");
    const masks = resolveShellRestrictedMasks(envWithSavedApiKeys(env), undefined, root);
    if (!masks.ok) return { ok: false, error: `shell_exec: ${masks.reason}` };
    const net = await setupNetworkRun(profile, {
      ...(masks.masks.length === 0 ? {} : { masks: masks.masks }),
      ...(masks.tlsTerminate ? { tlsTerminate: true } : {}),
    });
    profile = net.profile;
    netClose = net.close;
    Object.assign(env, net.envAdditions);
  }

  const wrapped = wrapWithSandbox(
    { path: "/bin/sh", argv: ["sh", "-c", command], env, cwd: root },
    profile,
    { platform: process.platform, ...(launcher.path === undefined ? {} : { bwrapPath: launcher.path }) },
  );
  if (!wrapped.ok) {
    await netClose();
    return { ok: false, error: `shell_exec: sandbox refused the command: ${wrapped.reason}` };
  }
  return {
    ok: true,
    plan: { spawnArgs: [wrapped.command.path, ...wrapped.command.argv.slice(1)], env, netClose },
  };
}
