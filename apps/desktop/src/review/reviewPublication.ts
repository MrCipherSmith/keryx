import { useSyncExternalStore } from "react";
import type { PublicationRequest, PublicationSettings, PublicationState, PublicationVerdict } from "../../../../src/review/desk-publication-types";
import { errMessage } from "../lib/format";

type PreviewRequest = Extract<PublicationRequest, { kind: "preview" }>;
type Command = (request: PublicationRequest) => Promise<PublicationState>;
type Snapshot = {
  open: boolean;
  pending: PublicationRequest["kind"] | null;
  draft?: PublicationState | undefined;
  settings?: PublicationSettings | undefined;
  stale: boolean;
  requiresRefresh: boolean;
  error: string;
  accessLost: boolean;
  checking: boolean;
  decisions: number;
  submittedVerdict?: PublicationVerdict | undefined;
  editing: string | null;
  questionIndex: number;
  inlineOpen: boolean;
};

const initial: Snapshot = { open: false, pending: null, stale: true, requiresRefresh: false, error: "", accessLost: false, checking: false,
  decisions: 0, editing: null, questionIndex: 0, inlineOpen: false };
const unsupportedCli = "The selected Keryx CLI does not support review publishing. Update it or select Bundled in Settings → Desktop.";

/** One dialog/operation per scoped attempt. Its subscribers can move; the request and its generation do not. */
export function createReviewPublication() {
  let state = initial;
  let generation = 0;
  let queued: PreviewRequest | undefined;
  let localEdit: string | null | undefined;
  const listeners = new Set<() => void>();
  function patch(values: Partial<Snapshot>) {
    state = { ...state, ...values };
    listeners.forEach(listener => listener());
  }
  function invalidate() {
    generation++;
    queued = undefined;
    localEdit = undefined;
  }
  function outgoing(settings: PublicationSettings): PublicationSettings {
    // Until the operator edits here, let the backend use any edit saved elsewhere.
    const { bodyOverride: _saved, ...rest } = settings;
    return localEdit === undefined ? rest : { ...rest, bodyOverride: localEdit };
  }
  function accessLost(reason: string) {
    if (!state.open) return;
    // Keep a write locked until its promise settles, but never reveal its response after access loss.
    invalidate();
    patch({ pending: state.pending === "preview" ? null : state.pending, accessLost: true, draft: undefined,
      settings: undefined, editing: null, submittedVerdict: undefined, stale: true, checking: state.checking || state.pending === "submit", error: reason });
  }
  function failed(request: PublicationRequest, cause: unknown) {
    const reason = errMessage(cause);
    if (/^(access|configuration):/i.test(reason)) { accessLost(reason); return; }
    if (queued) return;
    const submitting = request.kind === "submit";
    const requiresRefresh = state.requiresRefresh || submitting || /^stale:/i.test(reason);
    const checking = state.checking || (submitting && !/^(stale|permission|configuration):/i.test(reason) &&
      !/^unavailable: (?:GitHub CLI could not start\.|Could not open a private terminal for Review publication\.|Complete the pending review confirmation in the dev terminal\.)/i.test(reason));
    const message = /\bunknown review command:\s*desk-publish\b/i.test(reason) ? unsupportedCli : reason;
    patch({ error: (state.checking || state.requiresRefresh) && state.error ? state.error : message,
      stale: state.stale || requiresRefresh || /^unavailable:/i.test(reason), requiresRefresh, checking });
  }
  function accept(request: PublicationRequest, result: PublicationState) {
    // Older CLIs return the same receipt diagnostics without the explicit wire flag.
    const uncertain = result.publicationUncertain || /^(The publication receipts disagree\.|Publication was recorded, but its details could not be confirmed\.|A previous submission has an unknown result\.)/i.test(result.blockedReason ?? "");
    const checking = !result.publishedUrl && (state.checking || !!uncertain);
    const requiresRefresh = state.requiresRefresh && !result.publishedUrl && !(request.kind === "preview" && request.refresh);
    const unknownReason = (uncertain ? result.blockedReason : undefined) || (!state.accessLost && state.error) ||
      "The publication outcome could not be confirmed.";
    patch({ draft: result, settings: result.settings, stale: requiresRefresh, requiresRefresh, accessLost: false, checking,
      error: checking ? unknownReason : requiresRefresh ? state.error : "",
      submittedVerdict: result.publishedVerdict ?? (request.kind === "submit" && result.publishedUrl ? result.settings.verdict : state.submittedVerdict),
      decisions: state.decisions + (request.kind === "skip" || request.kind === "submit" || result.publishedUrl ? 1 : 0) });
  }
  async function send(command: Command, first: PublicationRequest) {
    if (!state.open || ((state.accessLost || state.checking) && first.kind !== "preview")) return;
    if (state.pending) {
      if (state.pending === "preview" && first.kind === "preview") queued = first;
      return;
    }
    if (first.kind === "submit" && (state.stale || state.draft?.publishedUrl ||
        !state.draft?.canSubmit || state.draft.digest !== first.digest)) return;
    const requestGeneration = ++generation;
    const writing = first.kind !== "preview";
    let request: PublicationRequest | undefined = first;
    try {
      while (request) {
        patch({ pending: request.kind });
        try {
          const result = await command(request);
          if (requestGeneration !== generation) return;
          if (result?.version !== 1) throw new Error(unsupportedCli);
          if (!queued) accept(request, result);
        } catch (cause) {
          if (requestGeneration !== generation) return;
          failed(request, cause);
        }
        request = queued;
        queued = undefined;
      }
    } finally {
      if (requestGeneration === generation || writing) patch({ pending: null });
    }
  }
  function close() {
    if (state.pending && state.pending !== "preview") return;
    invalidate();
    patch({ ...initial, draft: undefined, settings: undefined, submittedVerdict: undefined, decisions: state.decisions,
      ...(state.checking && { checking: true, error: state.accessLost ? "" : state.error }) });
  }
  function open(command: Command, id: string) {
    if (state.open) return;
    patch({ open: true });
    void send(command, { kind: "preview", id, refresh: true });
  }
  function refresh(command: Command, id: string) {
    patch({ stale: true });
    void send(command, { kind: "preview", id, refresh: true,
      ...(state.settings && !state.checking && { settings: outgoing(state.settings) }) });
  }
  function update(command: Command, id: string, changes: Partial<PublicationSettings>) {
    if (!state.settings || state.checking || (state.pending && state.pending !== "preview")) return;
    const settings = { ...state.settings, verdictOverride: state.settings.verdictOverride ?? null, ...changes };
    patch({ settings, stale: true });
    void send(command, { kind: "preview", id, settings: outgoing(settings) });
  }
  function applyEdit(command: Command, id: string, value: string | null) {
    if (!state.settings || state.checking || (state.pending && state.pending !== "preview")) return;
    localEdit = value === null || value.trim() === "" ? null : value;
    patch({ editing: null, stale: true });
    void send(command, { kind: "preview", id, settings: outgoing(state.settings) });
  }
  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    open, close, send, outgoing, refresh, update, applyEdit, accessLost,
    setError: (error: string) => patch({ error }),
    setEditing: (editing: Snapshot["editing"]) => patch({ editing }),
    setInlineOpen: (inlineOpen: boolean) => patch({ inlineOpen }),
    moveQuestion: (offset: number) => patch({ questionIndex: state.questionIndex + offset }),
  };
}

export type ReviewPublication = ReturnType<typeof createReviewPublication>;

export function useReviewPublication(publication: ReviewPublication) {
  return useSyncExternalStore(publication.subscribe, publication.getSnapshot, publication.getSnapshot);
}

/** Hosts only need visibility and access state, not every editor keystroke. */
export function usePublicationVisibility(publication: ReviewPublication) {
  const open = useSyncExternalStore(publication.subscribe, () => publication.getSnapshot().open, () => publication.getSnapshot().open);
  const accessLost = useSyncExternalStore(publication.subscribe, () => publication.getSnapshot().accessLost, () => publication.getSnapshot().accessLost);
  return { open, accessLost };
}
