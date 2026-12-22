// Synthetic transcripts for the tests of this folder and of `skills cost`.
// Written by hand in the shape the reader expects; never copied from a real one.

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { projectSlug } from "./claude-transcript";

export interface FixtureUsage {
  readonly input?: number;
  readonly write?: number;
  readonly read?: number;
  readonly output?: number;
}

export function assistant(
  id: string,
  usage: FixtureUsage | undefined,
  calls: ReadonlyArray<{ id: string; name: string; input?: Record<string, unknown> }> = [],
  at = "2026-01-01T00:00:00.000Z",
): string {
  return JSON.stringify({
    type: "assistant",
    timestamp: at,
    message: {
      id,
      ...(usage && {
        usage: {
          input_tokens: usage.input ?? 0,
          cache_creation_input_tokens: usage.write ?? 0,
          cache_read_input_tokens: usage.read ?? 0,
          output_tokens: usage.output ?? 0,
        },
      }),
      content: calls.map((call) => ({ type: "tool_use", id: call.id, name: call.name, input: call.input ?? {} })),
    },
  });
}

export function result(toolUseId: string, content: unknown): string {
  return JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: toolUseId, content }] } });
}

export function prompt(text: string): string {
  return JSON.stringify({ type: "user", timestamp: "2026-01-01T00:00:00.000Z", message: { content: text } });
}

export function loadSkill(id: string, skill: string): { id: string; name: string; input: Record<string, unknown> } {
  return { id, name: "Skill", input: { skill } };
}

export function bash(id: string, command: string): { id: string; name: string; input: Record<string, unknown> } {
  return { id, name: "Bash", input: { command } };
}

/** Writes `<config>/projects/<slug of root>[suffix]/<relative>` and returns its path. */
export async function writeTranscript(
  configDir: string,
  projectRoot: string,
  relative: string,
  lines: readonly string[],
  slugSuffix = "",
): Promise<string> {
  const file = path.join(configDir, "projects", `${projectSlug(projectRoot)}${slugSuffix}`, relative);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, `${lines.join("\n")}\n`, "utf8");
  return file;
}
