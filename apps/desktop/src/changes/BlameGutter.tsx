// Inline blame for the change review (keryx-desktop-change-review R5, AC6 and AC15): the authors column
// of the diff. Blame loads lazily for one file and never blocks the diff: a timeout or an error shows
// a notice beside it, and the lines that are known stay visible.

import { useEffect, useState } from "react";
import { gitBlame } from "../platform/commands";
import type { BlameLine, BlameLines } from "./types";

export type BlameState = "off" | "loading" | "ready" | "timedOut" | "error";

export interface BlameResult {
  state: BlameState;
  /** By line number of the blamed side; empty while off, loading or failed. */
  lines: Record<number, BlameLine>;
  /** The reason for `timedOut` or `error`; null otherwise. */
  message: string | null;
}

export type BlameApi = (cwd: string, rev: string, path: string) => Promise<BlameLines>;

export interface BlameRequest {
  cwd: string;
  /** A revision, or `WORKTREE` for the working copy. */
  rev: string;
  path: string;
  /** False: nothing is requested and the hook stays `off`. */
  enabled: boolean;
  api?: BlameApi;
  /** A key that changes when the blamed content may have (the working copy's diff was re-read): blame is read again. */
  stamp?: unknown;
}

export const TIMED_OUT_REASON = "Blame timed out: authors may be missing for some lines.";

const OFF: BlameResult = { state: "off", lines: {}, message: null };

function reasonOf(error: unknown): string {
  if (typeof error === "string") return error;
  if (error instanceof Error) return error.message;
  return "unknown error";
}

/**
 * Loads blame for one file while `enabled`. A response for a file or revision that is no longer
 * requested is dropped, so a slow old answer cannot overwrite the current one.
 */
export function useBlame({ cwd, rev, path, enabled, api = gitBlame, stamp }: BlameRequest): BlameResult {
  const [result, setResult] = useState<BlameResult>(OFF);

  useEffect(() => {
    if (!enabled) {
      setResult(OFF);
      return;
    }
    let current = true;
    setResult({ state: "loading", lines: {}, message: null });
    api(cwd, rev, path).then(
      (blame) => {
        if (!current) return;
        setResult(
          blame.timedOut
            ? { state: "timedOut", lines: blame.lines, message: TIMED_OUT_REASON }
            : { state: "ready", lines: blame.lines, message: null },
        );
      },
      (error: unknown) => {
        if (!current) return;
        setResult({ state: "error", lines: {}, message: reasonOf(error) });
      },
    );
    return () => {
      current = false;
    };
  }, [cwd, rev, path, enabled, api, stamp]);

  return result;
}

/** One cell of the authors column: "author · YYYY-MM-DD · abc1234", "not committed", or empty. */
export function BlameCell({ line }: { line: BlameLine | undefined }) {
  if (line === undefined) return <span className="changes-blame" />;
  if (!line.committed) return <span className="changes-blame is-uncommitted">not committed</span>;
  return <span className="changes-blame">{`${line.author} · ${line.date} · ${line.commit.slice(0, 7)}`}</span>;
}

/** The reason blame is incomplete or failed; renders nothing in the other states. */
export function BlameNotice({ state, message }: { state: BlameState; message: string | null }) {
  if (state === "timedOut") {
    return <p className="changes-blame-notice" role="status">{message ?? TIMED_OUT_REASON}</p>;
  }
  if (state === "error") {
    return <p className="changes-blame-notice" role="status">{`Blame unavailable: ${message ?? "unknown error"}`}</p>;
  }
  return null;
}
