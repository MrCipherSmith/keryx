// The models of the lab: the list shipped with keryx, files the operator brings, and the download. A download runs in a
// container that sees one empty folder; keryx computes the SHA-256 outside that container and only then moves the file
// to the checked models.

import { createHash } from "node:crypto";
import { chmodSync, chownSync, constants, copyFileSync, createReadStream, existsSync, lstatSync, renameSync, rmSync, statfsSync } from "node:fs";
import path from "node:path";
import { writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { Docker, LAB_ROLE_LABEL, LAB_UID, hardening } from "./docker";
import { LAB_EXIT, LabError } from "./errors";
import { LabStore, readJsonFile } from "./state";

export const MIN_CONTEXT = 32_768;
const SHA = /^[0-9a-f]{64}$/;

export interface ModelPart {
  readonly url: string;
  readonly sizeBytes: number;
  readonly sha256: string;
}

export interface LabModel {
  readonly id: string;
  readonly source: "catalog" | "local";
  readonly url?: string;
  readonly revision?: string;
  /** Of all files together. */
  readonly sizeBytes: number;
  /** Of the file, or of the first part: it names the model in the store. */
  readonly sha256: string;
  /** All files in order, for a model published in parts. */
  readonly parts?: readonly ModelPart[];
  readonly license?: string;
  readonly memoryBytes?: number;
  readonly contextTokens?: number;
  /** A longer context for a computer with the memory for it. keryx alone takes 15 to 25 thousand tokens. */
  readonly larger?: { readonly contextTokens: number; readonly memoryBytes: number };
  readonly installed?: boolean;
  readonly fits?: boolean;
}

/** Something to fetch: an address with a fixed version, and what the file must be. */
export interface Download extends ModelPart {
  readonly label: string;
}

/** True when the parts agree with the entry they belong to. */
function partsFit(model: LabModel): boolean {
  const { parts } = model;
  if (parts === undefined) return true;
  return Array.isArray(parts) && parts.length > 1 && parts.length < 1000
    && parts[0].url === model.url && parts[0].sha256 === model.sha256
    && new Set(parts.map((part) => part.sha256)).size === parts.length
    && parts.every((part) => part.url.startsWith("https://") && part.url.includes(model.revision!) && SHA.test(part.sha256) && part.sizeBytes > 0)
    && parts.reduce((sum, part) => sum + part.sizeBytes, 0) === model.sizeBytes;
}

/** The files of a model in the store, each with what has to be fetched for it. */
export function modelDownloads(model: LabModel, store: LabStore): { readonly item: Download; readonly target: string }[] {
  const parts = model.parts ?? [{ url: model.url!, sizeBytes: model.sizeBytes, sha256: model.sha256 }];
  return store.modelFiles(model.sha256, parts.length).map((target, index) => ({
    item: { ...parts[index]!, label: parts.length === 1 ? model.id : `${model.id}, part ${index + 1} of ${parts.length}` }, target,
  }));
}

export function parseCatalog(raw: unknown): LabModel[] {
  const list = (raw as { schemaVersion?: unknown; models?: unknown } | undefined) ?? {};
  if (list.schemaVersion !== 1 || !Array.isArray(list.models)) throw new LabError("The model list of keryx is not readable.");
  return (list.models as LabModel[]).map((model) => {
    const pinned = typeof model.revision === "string" && model.revision !== "" && typeof model.url === "string" && model.url.startsWith("https://") && model.url.includes(model.revision);
    if (model.source !== "catalog" || !pinned || !SHA.test(model.sha256) || (model.contextTokens ?? 0) < MIN_CONTEXT || !(model.sizeBytes > 0) || !((model.memoryBytes ?? 0) > 0) || !partsFit(model)
      || (model.larger !== undefined && !(model.larger.contextTokens > model.contextTokens! && model.larger.memoryBytes > model.memoryBytes!))) {
      throw new LabError(`The model list of keryx has a broken entry: ${model.id}.`);
    }
    return model;
  });
}

function localModels(store: LabStore): LabModel[] {
  const raw = readJsonFile(path.join(store.dir("models"), "local.json")) as { models?: LabModel[] } | undefined;
  return Array.isArray(raw?.models) ? raw.models.filter((model) => SHA.test(model.sha256) && model.source === "local") : [];
}

export function listModels(catalog: readonly LabModel[], store: LabStore, budget?: number): LabModel[] {
  return [...catalog, ...localModels(store)].map(({ larger, ...model }) => ({
    ...model,
    ...(larger !== undefined && budget !== undefined && larger.memoryBytes <= budget ? larger : {}),
    installed: store.modelFiles(model.sha256, model.parts?.length).every((file) => existsSync(file)),
    ...(budget === undefined ? {} : { fits: modelMemory(model) <= budget }),
  }));
}

/** What the server of a model takes. A file the operator brought has no measured number, so it is its size and a margin. */
export function modelMemory(model: Pick<LabModel, "memoryBytes" | "sizeBytes">): number {
  return model.memoryBytes ?? model.sizeBytes + 4_000_000_000;
}

export function sha256File(file: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    // O_NOFOLLOW: a download container could leave a link to another file of the operator here.
    createReadStream(file, { flags: (constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0)) as unknown as string, highWaterMark: 4 * 1024 * 1024 })
      .on("data", (chunk) => hash.update(chunk))
      .on("error", reject)
      .on("end", () => resolve(hash.digest("hex")));
  });
}

export function gigabytes(bytes: number): string {
  return bytes > 0 && bytes < 1e8 ? `${Math.max(1, Math.round(bytes / 1e6))} MB` : `${(bytes / 1e9).toFixed(1)} GB`;
}

export function requireSpace(dir: string, bytes: number, what: string): void {
  const fs = statfsSync(dir);
  const free = Number(fs.bavail) * Number(fs.bsize);
  if (free < bytes + 1_000_000_000) throw new LabError(`Not enough space for ${what}: it needs ${gigabytes(bytes)} and 1 GB to spare, and ${gigabytes(free)} is free in ${dir}.`);
}

/** The user a container runs as when it must read or write files of the operator. Root on the computer is never passed on. */
export function hostUser(): { readonly uid: number; readonly gid: number } {
  const uid = process.getuid?.() ?? LAB_UID;
  const gid = process.getgid?.() ?? LAB_UID;
  return uid === 0 ? { uid: LAB_UID, gid: LAB_UID } : { uid, gid };
}

/** Lets {@link hostUser} use a path that root on the computer has just made. */
export function giveToContainer(target: string): void {
  if (process.getuid?.() === 0) chownSync(target, LAB_UID, LAB_UID);
}

/** Download containers of an interrupted command: one of them could still write to a file that is being checked. */
export async function removeDownloads(docker: Docker): Promise<void> {
  const ids = (await docker.ok(["ps", "--all", "--quiet", "--filter", `label=${LAB_ROLE_LABEL}=model-pull`])).split("\n").filter((id) => id.trim() !== "");
  await docker.remove(ids);
}

/**
 * Fetch one file into `target`. `image` is the keryx image (it has curl). The container joins Docker's ordinary network
 * and is given nothing but the incoming folder of this file.
 */
export async function download(docker: Docker, store: LabStore, image: string, item: Download, target: string): Promise<void> {
  await removeDownloads(docker);
  const dir = store.incoming(item.sha256);
  const part = path.join(dir, "file.part");
  const have = existsSync(part) ? lstatSync(part) : undefined;
  if (have !== undefined && (!have.isFile() || have.size > item.sizeBytes)) rmSync(part, { force: true });
  const left = item.sizeBytes - (have?.isFile() && have.size <= item.sizeBytes ? have.size : 0);
  requireSpace(dir, left, item.label);
  giveToContainer(dir);
  const user = hostUser();
  if (left > 0) {
    const result = await docker.raw([
      "run", "--rm", ...hardening({ user: `${user.uid}:${user.gid}`, memoryBytes: 512 * 1024 * 1024, pids: 64 }),
      "--label", `${LAB_ROLE_LABEL}=model-pull`,
      "-v", `${dir}:/incoming`, image,
      "curl", "--fail", "--location", "--proto", "=https", "--proto-redir", "=https", "--continue-at", "-",
      "--retry", "5", "--max-filesize", String(item.sizeBytes), "--progress-bar", "--output", "/incoming/file.part", "--", item.url,
    ], { inherit: true });
    if (result.code !== 0) throw new LabError(`The download of ${item.label} stopped. Run the same command again: it goes on from where it stopped.`, LAB_EXIT.checkFailed);
  }
  // The container is gone here, so the file cannot change between the sum and the move.
  const got = lstatSync(part, { throwIfNoEntry: false });
  const sum = got?.isFile() && got.size === item.sizeBytes ? await sha256File(part) : "a different size";
  if (sum !== item.sha256) {
    rmSync(dir, { recursive: true, force: true });
    throw new LabError(`The downloaded ${item.label} is not the expected file (SHA-256 ${item.sha256}, got ${sum}). It was deleted.`, LAB_EXIT.checkFailed);
  }
  chmodSync(part, 0o444);
  renameSync(part, target);
  rmSync(dir, { recursive: true, force: true });
}

/** Copy a GGUF file of the operator to the checked models. The caller has shown its sum and got a yes. */
export function addLocalModel(store: LabStore, file: string, sha256: string, sizeBytes: number): LabModel {
  const target = store.modelFile(sha256);
  const id = `local:${path.basename(file, ".gguf").toLowerCase().replace(/[^a-z0-9._-]+/g, "-").slice(0, 60)}`;
  const known = localModels(store);
  const same = known.find((model) => model.sha256 === sha256);
  if (same !== undefined && existsSync(target)) return same;
  if (known.some((model) => model.id === id && model.sha256 !== sha256)) throw new LabError(`Another file is already added as ${id}. Rename this one.`);
  if (!existsSync(target)) {
    requireSpace(store.dir("models"), sizeBytes, path.basename(file));
    const part = `${target}.part`;
    copyFileSync(file, part, constants.COPYFILE_FICLONE);
    chmodSync(part, 0o444);
    renameSync(part, target);
  }
  const model: LabModel = { id, source: "local", sizeBytes, sha256 };
  writeOwnerOnlyFileAtomic(path.join(store.dir("models"), "local.json"), `${JSON.stringify({ schemaVersion: 1, models: [...known.filter((m) => m.id !== id), model] }, null, 2)}\n`);
  return model;
}
