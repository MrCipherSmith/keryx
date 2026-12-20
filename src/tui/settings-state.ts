// Flow 374: the I/O half of `/settings` — reads every setting from where its own
// command reads it, and hands the result to the pure row builder. Shared by the
// TUI modal and the readline table so the two can never disagree.
//
// What only the running session knows (the permission mode, plan, and the
// TUI's own toggles) comes in as `live`; everything else is read fresh. A read
// that fails falls back to the same default its command uses.

import { resolveExternalAgentsCapability } from "../capability/external-agents";
import { describeReasoningEffortSource } from "../commands/agent";
import type { ReasoningCommandModel } from "../commands/reasoning-report";
import { loadModelOwnDefaultEffort } from "../harness/routing/reasoning-effort-turn";
import type { PermissionMode } from "../commands/permission-mode";
import { loadProjectContextStatus } from "../gdskills/project-context-status";
import { loadPosture,type PolicyPosture } from "../commands/remote-policy-command";
import { readJevProfileForShell } from "../commands/review-jev-profile";
import { resolveExternalSetting } from "../lib/external-switch";
import { getProjectPermissionMode } from "../lib/permission-mode-config";
import { loadShellConfig } from "../lib/shell-config";
import { readRenderingSetting } from "../remote/rendering-config";
import { DEFAULT_RENDER_MODE } from "../remote/rendering-mode";
import { readJevEditGuardConfig } from "../review/jev-edit-guard-config";
import { RECOMMENDED_JEV_PROFILE } from "../review/jev-profile";
import { resolveThinkDisplayMode, type ThinkDisplayMode } from "./reasoning-display";
import type { SettingsSnapshot } from "./settings-model";
import { getThemeId } from "./theme";

/** The values only the running shell holds. The optional ones fall back to what was saved. */
export interface LiveSettings {
  permissionMode: PermissionMode;
  plan: boolean;
  guard?: boolean;
  routing?: boolean;
  thinkDisplay?: ThinkDisplayMode;
  reasoningOverride?: string | undefined;
  /**
   * Flow 550: the model the session's turns run. Its own `reasoning.defaultEffort` outranks
   * KERYX_REASONING_EFFORT and the saved effort in a turn's request, so the row shows it when it wins.
   */
  reasoningModel?: ReasoningCommandModel | undefined;
  /** A host that resolves the effort its turns send itself (the native session): shown as given. */
  reasoning?: SettingsSnapshot["reasoning"] | undefined;
  /**
   * What the running shell holds for a Telegram-started turn, when remote control is on. Absent: the
   * saved config is read instead, and a shell with no config shows Telegram as not connected.
   */
  telegram?: { defaultMode: "ask" | "trust"; runTimeoutMs: number; approvalTimeoutMs: number; inForce?: string };
}

function readReasoning(live: LiveSettings, globalEffort: string | undefined): SettingsSnapshot["reasoning"] {
  if (live.reasoning !== undefined) return live.reasoning;
  const sessionOverride = live.reasoningOverride;
  // `describeReasoningEffortSource` places the model's own default by the rule a turn's request goes by.
  const modelDefault = live.reasoningModel === undefined ? undefined : loadModelOwnDefaultEffort(live.reasoningModel);
  const resolved = describeReasoningEffortSource({ sessionOverride, globalEffort, modelDefault });
  if (resolved.source !== "session") return resolved;
  // Without the session override, who wins next start: the model's default, the variable, or the saved value?
  const afterRestart = describeReasoningEffortSource({ globalEffort, modelDefault });
  if (afterRestart.source === "env") return { ...resolved, envWinsOnRestart: true };
  if (afterRestart.source === "model") return { ...resolved, modelWinsOnRestart: true };
  return resolved;
}

function readRendering(dir: string | undefined): SettingsSnapshot["rendering"] {
  try {
    const { mode, saveable } = readRenderingSetting(dir);
    return { mode, saveable };
  } catch {
    return { mode: DEFAULT_RENDER_MODE, saveable: false };
  }
}

async function orElse<T>(read: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await read();
  } catch {
    return fallback;
  }
}

function readTelegram(live: LiveSettings, configDir: string | undefined): { posture?: PolicyPosture } {
  try {
    const running = live.telegram;
    const posture = loadPosture({
      ...(configDir !== undefined ? { dir: configDir } : {}),
      ...(running !== undefined
        ? {
            running: () => ({
              defaultMode: running.defaultMode,
              runTimeoutMs: running.runTimeoutMs,
              approvalTimeoutMs: running.approvalTimeoutMs,
            }),
            ...(running.inForce !== undefined ? { inForce: () => running.inForce } : {}),
          }
        : {}),
    });
    return posture === undefined ? {} : { posture };
  } catch {
    return {};
  }
}

export async function loadSettingsSnapshot(cwd: string, live: LiveSettings, configDir?: string): Promise<SettingsSnapshot> {
  const saved = loadShellConfig(configDir);
  const projectMode = getProjectPermissionMode(cwd, configDir);
  const [externalPrivacy, editGuard, projectContext, jevProfile, agents] = await Promise.all([
    orElse(() => resolveExternalSetting({ cwd, ...(configDir !== undefined ? { dir: configDir } : {}) }), { value: "on" as const, source: "default" as const }),
    orElse(async () => (await readJevEditGuardConfig(cwd)).enabled, false),
    orElse(
      async () => {
        const status = await loadProjectContextStatus(cwd);
        return { enforcement: status.enforcement, maxBytes: status.maxBytes, ...(status.configError !== undefined ? { configError: true } : {}) };
      },
      { enforcement: "warn" as const, maxBytes: 131072, configError: true },
    ),
    orElse(() => readJevProfileForShell(cwd), {} as Record<string, unknown>),
    orElse(() => resolveExternalAgentsCapability({ cwd }), { ok: false as const, reason: "could not be read" }),
  ]);
  return {
    permissionMode: live.permissionMode,
    ...(projectMode !== undefined ? { projectPermissionMode: projectMode } : {}),
    plan: live.plan,
    guard: live.guard ?? saved.turnGuard?.enabled === true,
    editGuard,
    projectContext,
    routing: live.routing ?? saved.routingClassifier?.enabled === true,
    externalPrivacy,
    reasoning: readReasoning(live, saved.reasoningEffort),
    thinkDisplay: live.thinkDisplay ?? resolveThinkDisplayMode(saved.thinkDisplay),
    theme: getThemeId(),
    jevProfile: {
      on: RECOMMENDED_JEV_PROFILE.filter((entry) => jevProfile[entry.key] === true).length,
      total: RECOMMENDED_JEV_PROFILE.length,
    },
    externalAgents: agents.ok ? { on: true } : { on: false, reason: agents.reason },
    rendering: readRendering(configDir),
    telegram: readTelegram(live, configDir),
  };
}
