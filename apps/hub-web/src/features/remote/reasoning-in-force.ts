import { useEffect, useRef } from 'react';
import type { Control } from '../../api/remote';
import { sessionPath, useAppliedReceipt, useRemoteAction, useRemoteQuery } from '../../api/remote-hooks';
import type { Controller } from './shared';

type Effort = Control['SessionConfig']['reasoningEffort'];
const EFFORTS: readonly Effort[] = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

/** The `reasoning.show` result: the level in force and the config version it belongs to. */
function shownLevel(outcome: Control['CommandOutcome'] | undefined): { effort: Effort; configVersion: number } | undefined {
  const result = outcome?.status === 'applied' ? outcome.result : null;
  if (result === null || typeof result !== 'object' || Array.isArray(result)) return undefined;
  const { effort, configVersion } = result as { effort?: unknown; configVersion?: unknown };
  const level = EFFORTS.find((value) => value === effort);
  return level === undefined || typeof configVersion !== 'number' ? undefined : { effort: level, configVersion };
}

/**
 * Flow 550: the reasoning level the session's next turn sends. A native session's config holds only its starting level,
 * which the model's own default outranks until the session chooses one, so the panel reads the session's own
 * `reasoning.show` (under this controller, once per config version) instead of the config.
 * - `known: true` with the level once it is read for the current config version.
 * - `known: true` with the config's level when the session publishes no `reasoning.show`: there the config is what a turn sends.
 * - `known: false` while it is being read, or cannot be read (no controller, a refused read).
 */
export function useReasoningInForce(record: Control['SessionRecord'], control: Controller): { known: true; effort: Effort } | { known: false } {
  const path = sessionPath(record.projectId, record.sessionId);
  const catalogue = useRemoteQuery<Control['CommandCatalogue']>(['catalogue', record.sessionId], path + '/commands');
  const action = useRemoteAction<Control['CommandOutcome']>();
  const observed = useAppliedReceipt(record, action.data, (outcome) => outcome.status !== 'queued');
  const shown = shownLevel(observed.data ?? action.data);
  const entries = catalogue.data?.entries;
  const entry = Array.isArray(entries) ? entries.find((item) => item.commandName === 'reasoning.show') : undefined;
  const asked = useRef<string | undefined>(undefined);
  const configVersion = record.config.configVersion;
  const binding = control.binding;
  const ready = control.active && binding !== null && entry?.availability === 'available' && catalogue.data !== undefined;
  useEffect(() => {
    if (!ready || binding === null || catalogue.data === undefined) return;
    const key = `${configVersion}:${binding.controllerLeaseId}`;
    if (asked.current === key) return;
    asked.current = key;
    action.mutate({ path: path + '/commands/invoke', body: { expectedSessionVersion: control.advanceVersion(record.version), controller: binding,
      expectedConfigVersion: configVersion, catalogueDigest: catalogue.data.catalogueDigest, commandName: 'reasoning.show', arguments: {},
      busyPolicy: 'reject' } satisfies Control['CommandInvoke'] });
  }, [ready, binding, catalogue.data, configVersion, path, action, control, record.version]);
  if (catalogue.data !== undefined && entry === undefined) return { known: true, effort: record.config.reasoningEffort };
  return shown !== undefined && shown.configVersion === configVersion ? { known: true, effort: shown.effort } : { known: false };
}
