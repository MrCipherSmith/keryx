import { useEffect, useState } from 'react';
import type { Control } from '../../api/remote';
import { sessionPath, useAppliedReceipt, useRemoteAction, useRemoteQuery } from '../../api/remote-hooks';
import type { Controller } from './shared';

export type Effort = Control['SessionConfig']['reasoningEffort'];
const EFFORTS: readonly Effort[] = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
/**
 * How long the panel shows a queued read as on its way: the Hub's delivery deadline for a session command (the `expiresAt` of
 * src/hub/remote-v2/commands.ts `sessionCommand`). At that deadline the Hub fails a read the machine has not answered
 * (delivery.ts `expirePendingCommands`), as command-expired when it was not delivered and as recovery-required when it was. The
 * operation read then ends the read here, but only once a Hub event brings it to this panel; past the deadline the panel says so
 * on its own clock too. Whether the read still holds the session's slot is the Hub's to say (`useSessionSlot`). The value is a
 * copy: the browser cannot import the Hub's literal, so tests/remote-read-deadline.case.ts fails when the two drift.
 */
export const READ_ANSWER_MS = 60_000;

/** The `reasoning.show` result: the level in force and the config version it belongs to. */
function shownLevel(outcome: Control['CommandOutcome'] | undefined): { effort: Effort; configVersion: number } | undefined {
  const result = outcome?.status === 'applied' ? outcome.result : null;
  if (result === null || typeof result !== 'object' || Array.isArray(result)) return undefined;
  const { effort, configVersion } = result as { effort?: unknown; configVersion?: unknown };
  const level = EFFORTS.find((value) => value === effort);
  return level === undefined || typeof configVersion !== 'number' ? undefined : { effort: level, configVersion };
}

/**
 * What the panel knows about the level the session's next turn sends.
 * - `known`: read for the current config version (`read`), or the config's own level when the session publishes no `reasoning.show` (`config`).
 * - `unread`: nobody asked yet. `outdated`: the last read belongs to an older config version.
 * - `reading`: the read is on its way. `failed`: the Hub or the session refused it, or it could not be followed.
 * - `no-control`: a read needs this panel's controller lease.
 */
export type LevelInForce =
  | { state: 'known'; effort: Effort; source: 'read' | 'config' }
  | { state: 'unread' | 'outdated' | 'reading' | 'no-control' }
  | { state: 'failed'; error: unknown; code: string | null };

/**
 * Flow 550 (review r3 FE-001): the level in force, read only when the operator asks for it.
 * `reasoning.show` is a session command: the Hub holds the session's single pending slot for it until the machine
 * answers, and every other operation of the session gets 409 session-busy meanwhile. So nothing reads it on mount or on
 * a config change, and nothing retries it on its own: the operator's `read()` is the only trigger, and a refused read
 * waits for the operator to ask again. Saving never needs it: an untouched panel sends the stored level. `canRead` says that
 * this read can be made and is not on its way; whether the session's slot is free for it is `useSessionSlot`'s.
 */
export function useReasoningInForce(record: Control['SessionRecord'], control: Controller): { level: LevelInForce; read: () => void; canRead: boolean } {
  const path = sessionPath(record.projectId, record.sessionId);
  const catalogue = useRemoteQuery<Control['CommandCatalogue']>(['catalogue', record.sessionId], path + '/commands');
  const action = useRemoteAction<Control['CommandOutcome']>({ slotOf: record.sessionId });
  const observed = useAppliedReceipt(record, action.data, (outcome) => outcome.status !== 'queued');
  const outcome = observed.data ?? action.data;
  const shown = shownLevel(outcome);
  const entries = catalogue.data?.entries;
  const entry = Array.isArray(entries) ? entries.find((item) => item.commandName === 'reasoning.show') : undefined;
  const configVersion = record.config.configVersion;
  // Review r5 (FE4-004): a queued read the machine never answers stops counting as on its way once the Hub's delivery
  // deadline for a session command has passed since the Hub accepted it.
  const acceptedAt = action.submittedAt;
  const queuedOperation = outcome?.status === 'queued' ? `${outcome.operationId}@${acceptedAt}` : null;
  const [lapsed, setLapsed] = useState<string | null>(null);
  useEffect(() => {
    if (queuedOperation === null) return;
    const timer = setTimeout(() => setLapsed(queuedOperation), Math.max(0, acceptedAt + READ_ANSWER_MS - Date.now()));
    return () => clearTimeout(timer);
  }, [queuedOperation, acceptedAt]);
  const unanswered = queuedOperation !== null && lapsed === queuedOperation && !observed.error;
  // A queued read is on its way until the machine answers it, until the Hub can no longer tell us (the follow failed), or
  // until it went unanswered past the deadline.
  const reading = action.isPending || (outcome?.status === 'queued' && !observed.error && !unanswered);
  const canRead = control.active && control.binding !== null && entry?.availability === 'available' && catalogue.data !== undefined && !reading;
  function read() {
    const binding = control.binding;
    if (!canRead || binding === null || catalogue.data === undefined) return;
    action.mutate({ path: path + '/commands/invoke', body: { expectedSessionVersion: control.advanceVersion(record.version), controller: binding,
      expectedConfigVersion: configVersion, catalogueDigest: catalogue.data.catalogueDigest, commandName: 'reasoning.show', arguments: {},
      busyPolicy: 'reject' } satisfies Control['CommandInvoke'] });
  }
  function levelOf(): LevelInForce {
    if (catalogue.data !== undefined && entry === undefined) return { state: 'known', effort: record.config.reasoningEffort, source: 'config' };
    if (shown !== undefined && shown.configVersion === configVersion) return { state: 'known', effort: shown.effort, source: 'read' };
    if (reading) return { state: 'reading' };
    if (!control.active) return { state: 'no-control' };
    if (action.error) return { state: 'failed', error: action.error, code: null };
    if (observed.error) return { state: 'failed', error: observed.error, code: null };
    if (unanswered) return { state: 'failed', error: null, code: 'unanswered' };
    if (outcome !== undefined && outcome.status !== 'applied' && outcome.status !== 'confirmation-required') return { state: 'failed', error: null, code: outcome.errorCode ?? outcome.status };
    if (shown !== undefined) return { state: 'outdated' };
    if (outcome?.status === 'applied') return { state: 'failed', error: null, code: 'invalid-result' };
    return { state: 'unread' };
  }
  return { level: levelOf(), read, canRead };
}
