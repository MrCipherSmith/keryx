// Voice for the assistant's Telegram topics: a voice note is turned into text by the local `kesha` CLI before it
// is handed to the chat, and the recap of a reply to a voice note is spoken by `kesha say`.
//
// Everything that runs a process goes through an injectable `KeshaRunner`, so a test never starts kesha. The audio
// is written to a temp file in the assistant directory (owner-only) and removed again whatever happens. Nothing
// here logs a token or a download URL; the caller hands over bytes, not links.

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { assistantDirPath, ensureAssistantDir } from "./paths";

/** Time allowed for one transcription or one synthesis. */
export const KESHA_TIMEOUT_MS = 120_000;
/** Most a spoken recap holds when it is built here rather than by the model. */
export const FALLBACK_RECAP_MAX = 400;
/** Largest text handed to the speech engine. */
export const SPEECH_TEXT_MAX = 3_000;

/** A failure with a reason short enough to show the operator as it is. */
export class VoiceError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = "VoiceError";
  }
}

export interface KeshaRunOptions {
  timeoutMs: number;
  /** Text written to the process's stdin. */
  stdin?: string;
}

/** Runs `kesha <args>` and returns its stdout; throws a `VoiceError` with a short reason when it cannot. */
export type KeshaRunner = (args: readonly string[], options: KeshaRunOptions) => Promise<string>;

export interface VoiceDeps {
  /** Test seam: replaces the process runner. */
  run?: KeshaRunner;
  timeoutMs?: number;
}

/** `kesha` from PATH, or from bun's global bin directory (a detached daemon often has a short PATH). */
export function resolveKesha(): string | undefined {
  try {
    const found = Bun.which("kesha", { PATH: process.env["PATH"] ?? "" });
    if (found !== null && found !== undefined) return found;
  } catch {
    // fall through to the fixed place
  }
  const bunBin = path.join(homedir(), ".bun", "bin", "kesha");
  return existsSync(bunBin) ? bunBin : undefined;
}

/** The first line of a failure, with paths of our temp files taken out, cut to something that fits a chat line. */
function shortReason(text: string, fallback: string): string {
  const line = text
    .split("\n")
    .map((part) => part.trim())
    .find((part) => part.length > 0);
  if (line === undefined) return fallback;
  const clean = line.replace(/\S*voice-tmp\S*/g, "<file>");
  return clean.length > 160 ? `${clean.slice(0, 159)}…` : clean;
}

const OUTPUT_CAP = 1_000_000;

export const defaultKeshaRunner: KeshaRunner = (args, options) =>
  new Promise<string>((resolve, reject) => {
    const bin = resolveKesha();
    if (bin === undefined) {
      reject(new VoiceError("kesha is not installed"));
      return;
    }
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(bin, [...args], { stdio: [options.stdin === undefined ? "ignore" : "pipe", "pipe", "pipe"] });
    } catch (error) {
      reject(new VoiceError(shortReason(error instanceof Error ? error.message : "", "kesha could not be started")));
      return;
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (settle: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      settle();
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(() => reject(new VoiceError(`kesha took longer than ${Math.round(options.timeoutMs / 1000)} s`)));
    }, options.timeoutMs);
    child.stdout?.on("data", (chunk: Buffer) => {
      if (stdout.length < OUTPUT_CAP) stdout += chunk.toString("utf8");
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < 8_000) stderr += chunk.toString("utf8");
    });
    child.on("error", (error) => finish(() => reject(new VoiceError(shortReason(error.message, "kesha could not be started")))));
    child.on("close", (code) =>
      finish(() => (code === 0 ? resolve(stdout) : reject(new VoiceError(shortReason(stderr, `kesha stopped with code ${code ?? "?"}`))))),
    );
    if (options.stdin !== undefined) {
      child.stdin?.on("error", () => undefined);
      child.stdin?.end(options.stdin);
    }
  });

function tempDir(dir: string | undefined): string {
  ensureAssistantDir(dir);
  const tmp = path.join(assistantDirPath(dir), "voice-tmp");
  mkdirSync(tmp, { recursive: true, mode: 0o700 });
  return tmp;
}

function tempFile(dir: string | undefined, extension: string): string {
  return path.join(tempDir(dir), `${Date.now()}-${randomBytes(6).toString("hex")}.${extension}`);
}

/** Speech to text. The bytes are written to an owner-only temp file that is removed before this returns. */
export async function transcribeAudio(dir: string | undefined, bytes: Uint8Array, deps: VoiceDeps = {}, extension = "ogg"): Promise<string> {
  const file = tempFile(dir, /^[a-z0-9]{1,5}$/.test(extension) ? extension : "ogg");
  try {
    writeFileSync(file, bytes, { mode: 0o600 });
    const out = await (deps.run ?? defaultKeshaRunner)([file, "--format", "transcript", "-q"], { timeoutMs: deps.timeoutMs ?? KESHA_TIMEOUT_MS });
    const text = transcriptText(out);
    if (text.length === 0) throw new VoiceError("no speech was recognised");
    return text;
  } finally {
    rmSync(file, { force: true });
  }
}

/** kesha prints a `[lang: ru, confidence: 1.00]` line after the transcript; it is not part of what was said. */
export function transcriptText(out: string): string {
  return out
    .split("\n")
    .filter((line) => !/^\s*\[lang:[^\]]*\]\s*$/.test(line))
    .join("\n")
    .trim();
}

export function hasCyrillic(text: string): boolean {
  return /[Ѐ-ӿ]/.test(text);
}

/** Text to speech as an OGG/Opus voice note. */
export async function synthesizeSpeech(dir: string | undefined, text: string, deps: VoiceDeps = {}): Promise<Uint8Array> {
  const spoken = text.length > SPEECH_TEXT_MAX ? text.slice(0, SPEECH_TEXT_MAX) : text;
  const file = tempFile(dir, "ogg");
  try {
    const args = ["say", "--format", "ogg-opus", "--out", file, ...(hasCyrillic(spoken) ? ["--lang", "ru"] : [])];
    // The text goes in on stdin: a text that starts with a dash must not be read as an option.
    await (deps.run ?? defaultKeshaRunner)(args, { timeoutMs: deps.timeoutMs ?? KESHA_TIMEOUT_MS, stdin: spoken });
    const bytes = readFileSync(file);
    if (bytes.length === 0) throw new VoiceError("kesha produced no audio");
    return new Uint8Array(bytes);
  } catch (error) {
    throw error instanceof VoiceError ? error : new VoiceError(shortReason(error instanceof Error ? error.message : "", "kesha produced no audio"));
  } finally {
    rmSync(file, { force: true });
  }
}

/**
 * A recap without a model: the first sentences of the prose of a reply, with code, links and Markdown marks taken
 * out, at most `FALLBACK_RECAP_MAX` characters.
 */
export function fallbackRecap(reply: string): string {
  const prose = reply
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/^\s{0,3}(#{1,6}|[-*+>]|\d+[.)])\s+/gm, "")
    .replace(/[*_~|]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (prose === "") return "";
  const sentences = prose.match(/[^.!?…]+(?:[.!?…]+|$)/g)?.map((part) => part.trim()).filter((part) => part.length > 0) ?? [prose];
  let recap = "";
  for (const sentence of sentences.slice(0, 3)) {
    const next = recap === "" ? sentence : `${recap} ${sentence}`;
    if (next.length > FALLBACK_RECAP_MAX) break;
    recap = next;
  }
  if (recap === "") recap = `${(sentences[0] ?? prose).slice(0, FALLBACK_RECAP_MAX - 1)}…`;
  return recap;
}
