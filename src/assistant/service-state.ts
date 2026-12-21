// The assistant service (assistant v2 P3 slice 1; docs/decisions/assistant-v2/ADR-0002-assistant-service.md).
//
// With the `service` switch on (switches.ts, or `KERYX_ASSISTANT_SERVICE=1`) the assistant process hosts the assistant chat itself: it runs `keryx acp
// --profile assistant` as a supervised child and is that child's only client (src/acp/assistant-service.ts). Off by
// default; with the flag off none of these files is written and nothing reads them to any effect.
//
// Three files in the assistant directory:
//
//   service.json       { pid, child?: { pid, state, restarts, lastExit? }, attached? }  written by the service, read
//                      by `keryx acp --profile assistant` to refuse a chat Desktop spawned while the service owns it
//   service-chat.json  { sessionId, queue: [text...], running?: text }  the hosted session and its turn queue
//   service.sock       the socket apps attach on (`keryx assistant attach`, slice 2), owner-only
//
// This module knows no ACP: the host lives in src/acp, the daemon only gets a `chatHost` to start and stop.

import path from "node:path";
import { readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { assistantDirPath, ensureAssistantDir } from "./paths";
import { assistantSwitchOn, SWITCH_ENV } from "./switches";
import { processIsAlive } from "./telegram-runtime";
import { unlinkSync } from "node:fs";

/** The variable that overrides the `service` switch: `1` on, `0` off. */
export const ASSISTANT_SERVICE_ENV = SWITCH_ENV.service;

export function assistantServiceEnabled(env: Readonly<Record<string, string | undefined>> = process.env, dir?: string): boolean {
  return assistantSwitchOn("service", env, dir);
}

export const SERVICE_STATE_FILE = "service.json";
export const SERVICE_CHAT_FILE = "service-chat.json";

export function serviceStatePath(dir?: string): string {
  return path.join(assistantDirPath(dir), SERVICE_STATE_FILE);
}

export function serviceChatPath(dir?: string): string {
  return path.join(assistantDirPath(dir), SERVICE_CHAT_FILE);
}

export const SERVICE_SOCKET_FILE = "service.sock";

/** The Unix socket apps attach to the service on (ADR-0002, slice 2). */
export function serviceSocketPath(dir?: string): string {
  return path.join(assistantDirPath(dir), SERVICE_SOCKET_FILE);
}

export type ServiceChildState = "starting" | "running" | "restarting" | "waiting-for-desktop-chat" | "stopped";

export interface ServiceState {
  /** The assistant process that runs the service. */
  readonly pid: number;
  readonly child?: {
    readonly pid?: number;
    readonly state: ServiceChildState;
    readonly restarts: number;
    /** How the last child ended: its exit code, or the signal that ended it. */
    readonly lastExit?: string;
  };
  /** How many apps are attached to the service now (slice 2). */
  readonly attached?: number;
}

export function writeServiceState(dir: string | undefined, state: ServiceState): void {
  ensureAssistantDir(dir);
  writeOwnerOnlyFileAtomic(serviceStatePath(dir), `${JSON.stringify(state)}\n`);
}

export function readServiceState(dir?: string): ServiceState | undefined {
  const read = readConfigFile(serviceStatePath(dir));
  if (!read.ok) return undefined;
  try {
    const value = JSON.parse(read.text) as Partial<ServiceState> | null;
    return typeof value?.pid === "number" && Number.isInteger(value.pid) && value.pid > 0 ? (value as ServiceState) : undefined;
  } catch {
    return undefined;
  }
}

/** Remove `service.json` when it names `pid` (a newer service's file is left alone). */
export function removeServiceState(dir: string | undefined, pid: number): void {
  if (readServiceState(dir)?.pid !== pid) return;
  try {
    unlinkSync(serviceStatePath(dir));
  } catch {
    // Already gone.
  }
}

/** The refusal a chat that Desktop spawned gets while the service owns the assistant chat. */
export const SERVICE_OWNS_CHAT =
  "The background assistant runs the assistant chat, and this app is not set to open it there. Turn on Run the chat in the background in Settings → Assistant and open Keryx Desktop again, or write to the assistant in Telegram.";

/**
 * The variable the service sets for its chat child: the service's pid. It survives the CLI's own re-exec (a child
 * started without the safe Bun flags runs as a grandchild, whose parent pid is not the service).
 */
export const SERVICE_PARENT_ENV = "KERYX_ASSISTANT_SERVICE_PARENT";

/**
 * Whether a `keryx acp --profile assistant` process must refuse to open the chat: a live service owns it, and this
 * process is not that service's child — neither its parent pid nor the pid the service handed it in
 * `SERVICE_PARENT_ENV` (`ownPids`) names the service. False when no service file names a live process (the flag off).
 */
export function serviceOwnsChat(dir: string | undefined, ownPids: readonly (number | undefined)[], isAlive: (pid: number) => boolean = processIsAlive): boolean {
  const state = readServiceState(dir);
  if (state === undefined || !isAlive(state.pid)) return false;
  return !ownPids.includes(state.pid);
}

/** The pids that may name this process's service: its parent, and the one `SERVICE_PARENT_ENV` carries. */
export function serviceParentPids(env: Readonly<Record<string, string | undefined>>, ppid: number): number[] {
  const handed = Number(env[SERVICE_PARENT_ENV]);
  return Number.isInteger(handed) && handed > 0 ? [ppid, handed] : [ppid];
}
