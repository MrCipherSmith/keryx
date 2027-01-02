// What `keryx lab` keeps on the computer, all under `<keryx data>/lab`:
//   models/<sha256>.gguf     checked models, shared by every lab, read-only
//   models/local.json        models added from a file
//   incoming/<sha256>/       the only folder a download container can write to
//   engine/<sha256>/         llama.cpp for the Mac, unpacked from a checked archive
//   envs/<name>/             lab.json, the model key, and the relay's record and log

import { existsSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { ensureKeryxSubdir, keryxDataDir, readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { LabError } from "./errors";

export interface LabModelRef {
  readonly id: string;
  readonly sha256: string;
  readonly contextTokens: number;
}

export interface LabState {
  readonly schemaVersion: 1;
  readonly name: string;
  readonly project: string;
  /** The commit the copy started from. */
  readonly base: string;
  /** The last commit `lab changes` brought back. */
  readonly taken?: string;
  readonly model: LabModelRef;
  readonly modelOn: "container" | "host";
  /** The isolation and the model passed their check at this start. Without it nobody is let in. */
  readonly checked?: boolean;
  /** Memory of the model server for prompts it has read before. */
  readonly cacheMib: number;
}

export const LAB_NAME = /^[a-z0-9](?:[a-z0-9-]{0,28}[a-z0-9])?$/;

export class LabStore {
  readonly dataDir: string;
  constructor(dataDir?: string) { this.dataDir = keryxDataDir(dataDir); }

  dir(...segments: string[]): string { return ensureKeryxSubdir(["lab", ...segments], this.dataDir); }
  envDir(name: string): string { return this.dir("envs", name); }
  modelFile(sha256: string): string { return path.join(this.dir("models"), `${sha256}.gguf`); }

  read(name: string): LabState | undefined {
    const file = path.join(this.dataDir, "lab", "envs", name, "lab.json");
    const state = readJsonFile(file) as LabState | undefined;
    if (state === undefined) return undefined;
    if (state.schemaVersion !== 1 || state.name !== name || typeof state.project !== "string" || !/^[0-9a-f]{40,64}$/.test(String(state.base))) throw new LabError(`${file} is not readable; remove the lab with \`keryx lab down --name ${name}\`.`);
    return state;
  }

  write(state: LabState): void {
    writeOwnerOnlyFileAtomic(path.join(this.envDir(state.name), "lab.json"), `${JSON.stringify(state, null, 2)}\n`);
  }

  names(): string[] {
    const dir = path.join(this.dataDir, "lab", "envs");
    return existsSync(dir) ? readdirSync(dir).filter((name) => LAB_NAME.test(name)) : [];
  }

  remove(name: string): void {
    rmSync(path.join(this.dataDir, "lab", "envs", name), { recursive: true, force: true });
  }

  /** Drop the record of a lab and keep its folder. */
  forget(name: string): void {
    rmSync(path.join(this.dataDir, "lab", "envs", name, "lab.json"), { force: true });
  }

  /** A folder of its own for one download, kept between attempts so that a broken one goes on. */
  incoming(sha256: string): string {
    return this.dir("incoming", sha256);
  }
}

export function readJsonFile(file: string): unknown {
  if (!existsSync(file)) return undefined;
  const read = readConfigFile(file);
  if (!read.ok) return undefined;
  try { return JSON.parse(read.text) as unknown; } catch { return undefined; }
}
