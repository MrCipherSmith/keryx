// The program that runs the model: llama.cpp `llama-server`, one fixed build for both variants.

import { Docker, NO_PROXY_ENV, hardening, labNames, labels, LAB_ROLE_LABEL } from "./docker";
import { LabError } from "./errors";
import { giveToContainer, hostUser, modelMemory, type Download, type LabModel } from "./models";
import type { LabStore } from "./state";
import { chmodSync } from "node:fs";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";

export const ENGINE_VERSION = "b13880";
/** `server-b13880`, amd64 and arm64. */
export const ENGINE_IMAGE = "ghcr.io/ggml-org/llama.cpp@sha256:32ba20005892c83df1b9f609a27b5ccf58aa45e2f7539694a95c7dc971548461";
export const ENGINE_IMAGE_BYTES = 316_000_000;
/** The same build for a Mac with Apple silicon. */
export const ENGINE_MAC: Download = {
  label: `llama.cpp ${ENGINE_VERSION} for macOS`,
  url: `https://github.com/ggml-org/llama.cpp/releases/download/${ENGINE_VERSION}/llama-${ENGINE_VERSION}-bin-macos-arm64.tar.gz`,
  sizeBytes: 17_999_232,
  sha256: "9f245b4069528caf10d583ab8a99d784d5419fbae10915ec8f6af888b120d782",
};
export const MODEL_PORT = 8080;

/** All cores at once slow the answer down (measured: 10 of 10 threads gave 7 tokens/s, 6 gave 18). */
export function modelThreads(cpus: number): number {
  return Math.max(1, Math.ceil(cpus * 0.6));
}

/**
 * Memory for prompts the server has read before, in MiB: half of what the model leaves free, up to 4 GiB, so that a
 * second lab still fits. Without a limit llama.cpp takes 8 GiB, and a second conversation in keryx ends the server for
 * lack of memory (measured).
 */
export function promptCacheMib(budgetBytes: number, memoryBytes: number): number {
  return Math.max(0, Math.min(4096, Math.floor((budgetBytes - memoryBytes) / 2 / (1024 * 1024))));
}

/** Settings of `llama-server` that both variants share. */
export function serverArgs(options: { readonly model: string; readonly id: string; readonly contextTokens: number; readonly host: string; readonly port: number; readonly keyFile: string; readonly cacheMib: number }): string[] {
  return [
    "-m", options.model, "--alias", options.id,
    "--host", options.host, "--port", String(options.port),
    "-c", String(options.contextTokens), "-np", "1", "--cache-ram", String(options.cacheMib),
    "--offline", "--api-key-file", options.keyFile,
    "--no-ui", "--no-ui-mcp-proxy",
  ];
}

const keyPath = (store: LabStore, name: string): string => path.join(store.envDir(name), "model.key");

/** A new key for every start of a lab. */
export function newModelKey(store: LabStore, name: string): string {
  const key = randomBytes(32).toString("hex");
  writeOwnerOnlyFileAtomic(keyPath(store, name), key);
  giveToContainer(keyPath(store, name));
  return key;
}

export function modelKey(store: LabStore, name: string): { readonly file: string; readonly key: string } {
  const file = keyPath(store, name);
  const read = readConfigFile(file);
  if (!read.ok || !/^[0-9a-f]{64}$/.test(read.text)) throw new LabError(`The model key of the lab ${name} is missing. Run \`keryx lab down\` and \`keryx lab up\`.`);
  return { file, key: read.text };
}

export async function startModelContainer(docker: Docker, store: LabStore, options: { readonly name: string; readonly model: LabModel; readonly contextTokens: number; readonly cacheMib: number; readonly cpus: number; readonly image?: string }): Promise<void> {
  const { name, model } = options;
  const names = labNames(name);
  const user = hostUser();
  const files = store.modelFiles(model.sha256, model.parts?.length);
  files.forEach((file) => chmodSync(file, 0o444));
  const inside = (file: string): string => `/models/${path.basename(file)}`;
  await docker.ok([
    "run", "--detach", "--name", names.model, ...labels(name, "model"),
    "--network", names.network, "--network-alias", "model", "--restart", "on-failure:3",
    // A quarter of the usual share: on a busy computer other programs go first. An idle one is used in full.
    "--cpu-shares", "256",
    ...hardening({ user: `${user.uid}:${user.gid}`, memoryBytes: Math.round(modelMemory(model) * 1.1) + options.cacheMib * 1024 * 1024 }), ...NO_PROXY_ENV,
    ...files.flatMap((file) => ["-v", `${file}:${inside(file)}:ro`]), "-v", `${modelKey(store, name).file}:/model.key:ro`,
    options.image ?? ENGINE_IMAGE,
    ...serverArgs({ model: inside(files[0]!), id: model.id, contextTokens: options.contextTokens, host: "0.0.0.0", port: MODEL_PORT, keyFile: "/model.key", cacheMib: options.cacheMib }),
    "-t", String(modelThreads(options.cpus)),
  ], {}, "Starting the model");
}

/** `model-gate` on the Mac variant: stands in the closed network under the name of the model. */
export function gateArgs(name: string, image: string): string[] {
  const names = labNames(name);
  return [
    "run", "--rm", "-i", "--name", names.model, ...labels(name, "model"), "--label", `${LAB_ROLE_LABEL}.kind=gate`,
    "--network", names.network, "--network-alias", "model",
    ...hardening({ user: "10001:10001", memoryBytes: 512 * 1024 * 1024, pids: 64, tmpBytes: 64 * 1024 * 1024 }), ...NO_PROXY_ENV,
    image, "keryx", "lab", "gate",
  ];
}
