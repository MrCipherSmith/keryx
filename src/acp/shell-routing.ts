// `_keryx/routing/get|set` (Keryx Desktop Client, specification §3.9.3a): the Routing tab of the
// client's Settings.
//
// Routing is not a session's: the `/route` opt-in lives in the user's shell config and the model
// tiers in the user's routing layer. `/routing tiers` and `/route` reach the same files through
// `_keryx/command`, which needs a held session and is refused while that session's turn runs —
// a settings page must depend on neither. These two requests take no session; `cwd` only names
// the project whose routing layer is shown beside the user's (omitted: the ACP process's own).

import { resolve } from "node:path";
import type { TierSettingsSnapshot } from "../harness/routing/model-class";
import { readRoutingSettings, type RoutingLocation } from "../harness/routing/settings";
import { loadShellConfig, updateShellConfig } from "../lib/shell-config";
import { AcpError, invalidParams } from "./jsonrpc";
import { KERYX_ACP_EXTENSION_METHODS } from "./profile";
import { requireObjectParams } from "./protocol";
import { describeTierSettings, saveTierSettings } from "./routing-tier-settings";

export interface AcpRoutingHost {
  readonly requireInitialized: (method: string) => void;
  /** The user's keryx config directory; omitted: the default one. */
  readonly configDir?: string;
  /**
   * The assistant profile's workspace (flow 542, r1 F-052): when given, the project layer is the workspace's whatever
   * `cwd` the client sends. Not given (shell profile): the client's `cwd`.
   */
  readonly pinnedCwd?: () => string;
}

/** What both requests answer: the `/route` opt-in and the tiers as `/routing tiers` describes them. */
export interface AcpRoutingSettings {
  readonly route: boolean;
  readonly tiers: TierSettingsSnapshot;
}

export type AcpRoutingHandler = (params: unknown) => Promise<AcpRoutingSettings>;

function refuse(method: string, message: string, data?: Record<string, unknown>): never {
  const error = invalidParams(`${method}: ${message}`, data);
  throw new AcpError(error.code, error.message, error.data);
}

export function createRoutingHandlers(host: AcpRoutingHost): { readonly requests: Readonly<Record<string, AcpRoutingHandler>> } {
  function open(method: string, params: unknown): { obj: Record<string, unknown>; location: RoutingLocation } {
    host.requireInitialized(method);
    const obj = requireObjectParams(params, method);
    const cwd = obj["cwd"];
    if (cwd !== undefined && cwd !== null && typeof cwd !== "string") refuse(method, "cwd must be a string, null or omitted", { received: cwd });
    return {
      obj,
      location: {
        cwd: host.pinnedCwd?.() ?? (typeof cwd === "string" && cwd.length > 0 ? resolve(cwd) : process.cwd()),
        ...(host.configDir === undefined ? {} : { configDir: host.configDir }),
      },
    };
  }

  function read(method: string, location: RoutingLocation): AcpRoutingSettings {
    try {
      return {
        route: loadShellConfig(host.configDir).routingClassifier?.enabled === true,
        tiers: describeTierSettings(readRoutingSettings(location)),
      };
    } catch (error) {
      refuse(method, error instanceof Error ? error.message : String(error));
    }
  }

  return {
    requests: {
      [KERYX_ACP_EXTENSION_METHODS.routingGet]: async (params) => {
        const method = KERYX_ACP_EXTENSION_METHODS.routingGet;
        return read(method, open(method, params).location);
      },
      [KERYX_ACP_EXTENSION_METHODS.routingSet]: async (params) => {
        const method = KERYX_ACP_EXTENSION_METHODS.routingSet;
        const { obj, location } = open(method, params);
        const route = obj["route"];
        const tiers = obj["tiers"];
        if (route !== undefined && typeof route !== "boolean") refuse(method, "route must be a boolean or omitted", { received: route });
        if (route === undefined && tiers === undefined) refuse(method, "nothing to save: pass route, tiers or both");
        if (tiers !== undefined) {
          const revision: unknown = tiers !== null && typeof tiers === "object" ? Reflect.get(tiers, "revision") : undefined;
          if (typeof revision !== "string" || !/^[a-f0-9]{64}$/.test(revision)) refuse(method, "tiers.revision must be the revision the settings were read at");
          try {
            await saveTierSettings(location, revision, tiers);
          } catch (error) {
            // A stale revision or a pool the engine rejects: the engine's own wording, as `/routing tiers` gives it.
            refuse(method, error instanceof Error ? error.message : String(error));
          }
        }
        if (route !== undefined) {
          updateShellConfig(
            (current) => ({ ...current, routingClassifier: { ...(current.routingClassifier ?? {}), enabled: route } }),
            host.configDir,
          );
        }
        return read(method, location);
      },
    },
  };
}
