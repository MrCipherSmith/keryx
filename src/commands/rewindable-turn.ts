// Where a turn of an interactive shell starts, for `/rewind`.
//
// The readline shell and the full-screen shell both keep one rewind point per turn: the archive index of the
// person's message. A rewind to a turn cuts the conversation back to just before that index.
//
// A session restored from the Team Hub is told once where it came from, in two lines the first turn adds in
// front of the person's message (`src/session/sync/restore-note.ts`). Those lines belong to the session, not
// to the turn: a rewind to the first turn has to cut the message and keep them, because the note is not given
// a second time. So the note goes into the history first and the point is recorded after it. Both shells start
// a turn through this one function, so neither can record the point on the wrong side of the note.

import type { NormalizedMessage } from "../harness/provider/types";
import type { RewindRecorder } from "../rewind/recorder";
import { addRestoreOriginNoteBeforeTurn, type AgentDeps, type AgentIO, type RunAgentTurnOptions } from "./agent";

export interface RewindableTurnStart {
  io: Pick<AgentIO, "onHistoryChange">;
  deps: AgentDeps;
  /** The live history of the session; the origin note is appended to it when this turn owes one. */
  history: NormalizedMessage[];
  /** The origin and the session the turn is about to be run with. */
  turn: Pick<RunAgentTurnOptions, "origin" | "slateSession" | "planDir">;
  /** Brings the shell's archive up to its history. */
  syncArchive: () => void;
  archive: () => readonly NormalizedMessage[];
  recorder: Pick<RewindRecorder, "beginTurn">;
  /** The line as the person typed it, shown in the list of rewind points. */
  prompt: string;
}

/** Gives the origin note a restored session still owes, then records the turn's rewind point behind it. */
export async function beginRewindableTurn(start: RewindableTurnStart): Promise<void> {
  await addRestoreOriginNoteBeforeTurn(start.io, start.deps, start.history, start.turn);
  start.syncArchive();
  start.recorder.beginTurn({ archiveIndex: start.archive().length, prompt: start.prompt });
}
