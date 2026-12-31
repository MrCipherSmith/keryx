import { getJson } from '../../api/client';
import type { HubFlow } from '../../api/types';
import { digestCriteria } from './shared';
import { Textarea } from '../../components/ui';
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { remoteGet } from "../../api/remote";
import { formatDate } from "../../i18n/format";
import { Markdown } from "../../components/Markdown";
import { SessionWorkspace, useWorkspaceCopy } from "./session-workspace";
import { useTranslation } from "react-i18next";
import type { MessageDeliveries, MessageDelivery } from "../../../../../src/remote-control/message-delivery";
import type { MachineSummary } from "../../../../../src/remote-control/protocol";
import type { Control } from "../../api/remote";
import { remoteProject } from "../../api/remote";
import {
  sessionPath,
  useRemoteAction,
  useAppliedReceipt,
  useRemoteQuery,
} from "../../api/remote-hooks";
import { useHub } from "../../app/hub-context";
import { useDraft, useDraftStore } from "../../state/drafts";
import {
  Button,
  EmptyState,
  Field,
  Input,
  Notice,
  PageHeading,
  Panel,
  Select,
} from "../../components/ui";
import {
  ActionFeedback,
  Definition,
  Feedback,
  useController,
  useOperator,
} from "./shared";
import { MessageComposer, QueueControls, messageDraftKey, prepareFlowMessageDraft, type MessageDraft } from "./work";
import { ForkSession } from "./fork";
import { LiveShells } from "./live-shells";
import { SessionState } from "./session-state";
import { usePushPresence } from "../push/presence";
import { SessionTranscript } from "./session-transcript";
import { Settings } from "./settings";
import { historyQueryKey, mergeTimeline, messageDeliveriesKey, observedDeliveries, type CommandEntry, type CommandOutcomeListener } from "./session-timeline";
export function SessionsView() {
  const hub = useHub();
  const { t } = useTranslation("remote");
  const [create, setCreate] = useState(false);
  // Set when the form is opened from the rejected-opening recovery, which unmounts the focused button.
  const [focusForm, setFocusForm] = useState(false);
  const sessions = useRemoteQuery<Control["SessionPage"]>(
    ["sessions"],
    remoteProject(hub.projectId ?? "") + "/sessions",
  );
  const machines = useRemoteQuery<{ machines: MachineSummary[] }>(
    ["machines"], "/machines?projectId=" + encodeURIComponent(hub.projectId ?? ""),
  );
  if (hub.location.sessionId)
    return (
      <SessionDetail
        key={hub.projectId + ":" + hub.location.sessionId}
        sessionId={hub.location.sessionId}
        onNewSession={() => { setCreate(true); setFocusForm(true); hub.navigate({ tab: "sessions", sessionId: undefined }); }}
      />
    );
  const before = <>
    <PageHeading
      title={t("sessions")}
      description={t("description")}
      action={<Button onClick={() => { setFocusForm(false); setCreate(!create); }}>{t("newSession")}</Button>}
    />
    {create && <CreateSession focusOnOpen={focusForm} />}
  </>;
  const after = <>
    <Feedback query={sessions} />
    {sessions.data?.sessions.length === 0 && (
      <EmptyState>{t("empty")}</EmptyState>
    )}
    <div className="grid min-w-0 gap-4 lg:grid-cols-2">
      {sessions.data?.sessions.map((s) => (
        <Panel
          key={s.sessionId}
          title={s.title}
          description={<SessionState session={s} machineRevoked={machines.data?.machines.find(machine => machine.machineId === s.machineId)?.revoked === true} />}
        >
          <dl className="space-y-3">
            <Definition label={t("machine")}>
              {machines.data?.machines.find(machine => machine.machineId === s.machineId)?.displayName ?? s.machineId}
            </Definition>
            <Definition label={t("checkout")}>{s.checkoutId}</Definition>
            <Definition label={t("controller")}>
              {s.controller?.actorId ?? "—"}
            </Definition>
          </dl>
          <Button
            variant="secondary"
            onClick={() =>
              hub.navigate({ tab: "sessions", sessionId: s.sessionId })
            }
          >
            {t("chatOpen")}
          </Button>
        </Panel>
      ))}
    </div>
  </>;
  return <div className="space-y-5">
    {hub.projectId
      ? <LiveShells key={hub.scopeKey + ":" + hub.projectId} projectId={hub.projectId} before={before} after={after} />
      : <>{before}{after}</>}
  </div>;
}
/** The first launch requirement that is not met, in the order the operator should fix them. */
function firstUnmetLaunchCondition({ operator, targetReady, hasTitle, flowsState, flowGone }: { operator: boolean; targetReady: boolean; hasTitle: boolean; flowsState: "ready" | "loading" | "failed"; flowGone: boolean }) {
  if (!operator) return "sessionLaunchOperatorOnly";
  if (!targetReady) return "sessionLaunchRequirements";
  if (!hasTitle) return "sessionLaunchEnterTitle";
  if (flowsState === "loading") return "sessionLaunchFlowsLoading";
  if (flowsState === "failed") return "sessionLaunchFlowsFailed";
  if (flowGone) return "sessionLaunchFlowGone";
  return null;
}
function CreateSession({ focusOnOpen = false }: { focusOnOpen?: boolean }) {
  const hub = useHub();
  const form = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (focusOnOpen) form.current?.querySelector("select")?.focus();
  }, [focusOnOpen]);
  const { t } = useTranslation("remote");
  const operator = useOperator();
  const machines = useRemoteQuery<{ machines: MachineSummary[] }>(
    ["machines"],
    "/machines?projectId=" + encodeURIComponent(hub.projectId ?? ""),
  );
  const action = useRemoteAction<Control["SessionOperationReceipt"]>();
  const [draft, setDraft, clearDraft] = useDraft(
    `remote-create:${hub.scopeKey}:${hub.projectId}`,
    { machineId: "", checkoutId: "", profileId: "", title: "", flowId: "", firstMessage: "" },
  );
  const m = machines.data?.machines.find(
    (m) => m.machineId === draft.machineId,
  );
  const checkouts = m?.inventory?.checkouts.filter((c) => c.projectId === hub.projectId) ?? [];
  const c = checkouts.find((c) => c.checkoutId === draft.checkoutId);
  const profile = c?.agentProfiles.find((p) => p.profileId === draft.profileId);
  const flows = useQuery({
    queryKey: [hub.scopeKey, hub.projectId, "flows"],
    queryFn: ({ signal }) => getJson<{ flows: HubFlow[] }>(remoteProject(hub.projectId ?? "") + "/flows", signal),
  });
  const eligible = flows.data?.flows.filter(flow => flow.status === "in-progress") ?? [];
  const selectedFlow = eligible.find(flow => flow.id === draft.flowId);
  const targetReady =
    m?.connected &&
    !m.revoked &&
    !m.recoveryRequired &&
    c?.available &&
    !c.busy &&
    profile?.adapter === "keryx-native-v1" &&
    profile.readiness === "ready";
  // A chosen Flow cannot be checked until the Flows are known: name that instead of blaming the Flow.
  const flowsState = !draft.flowId || flows.data ? "ready" : flows.isError ? "failed" : "loading";
  const flowGone = !!draft.flowId && !!flows.data && !selectedFlow;
  const blocker = firstUnmetLaunchCondition({ operator, targetReady: !!targetReady, hasTitle: !!draft.title.trim(), flowsState, flowGone });
  const ready = blocker === null;
  function submit() {
    if (!ready || !m?.inventory || !c || !profile || !hub.projectId) return;
    action.mutate(
      {
        path: remoteProject(hub.projectId) + "/sessions",
        body: {
          machineId: m.machineId,
          checkoutId: c.checkoutId,
          agentProfileId: profile.profileId,
          expectedInventoryVersion: m.inventory.inventoryVersion,
          expectedHeadSha: c.headSha,
          capabilityDigest: profile.capabilityDigest,
          policyDigest: profile.policyDigest,
          title: draft.title.trim(),
        } satisfies Control["SessionCreate"],
      },
      {
        onSuccess: async (receipt) => {
          if (selectedFlow) {
            const criteriaDigest = await digestCriteria(selectedFlow.criteria);
            useDraftStore.getState().put(
              messageDraftKey(hub.scopeKey, hub.projectId, receipt.sessionId),
              prepareFlowMessageDraft(selectedFlow, criteriaDigest, draft.firstMessage),
            );
          }
          // The next New session starts from a clean form, not from this session's Flow and first message.
          clearDraft();
          hub.navigate({ tab: "sessions", sessionId: receipt.sessionId });
        },
      },
    );
  }
  return (
    <div ref={form} className="contents">
    <Panel title={t("newSession")}>
      <Field label={t("machine")}>
        <Select
          value={draft.machineId}
          onChange={(e) =>
            setDraft({
              ...draft,
              machineId: e.target.value,
              checkoutId: "",
              profileId: "",
            })
          }
        >
          <option value="">{t("choose")}</option>
          {machines.data?.machines.map((m) => (
            <option
              key={m.machineId}
              value={m.machineId}
              disabled={!m.connected || m.revoked || m.recoveryRequired}
            >
              {m.displayName} · {t(m.connected ? "online" : "offline")}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={t("checkout")}>
        <Select
          value={draft.checkoutId}
          onChange={(e) =>
            setDraft({ ...draft, checkoutId: e.target.value, profileId: "" })
          }
        >
          <option value="">{t("choose")}</option>
          {checkouts.map((c) => (
              <option
                key={c.checkoutId}
                value={c.checkoutId}
                disabled={!c.available || c.busy}
              >
                {c.label}{!c.available ? ` · ${t("checkoutUnavailable")}` : !c.clean && ` · ${t("dirty")}`}{c.busy && ` · ${t("busy")}`}
              </option>
            ))}
        </Select>
      </Field>
      {m?.inventory && checkouts.length === 0 && <Notice>{t("sessionLaunchNoCheckouts")}</Notice>}
      {/* An unavailable checkout cannot be chosen, so its reason is shown without choosing it. */}
      {checkouts.filter((c) => !c.available).map((c) => {
        const reason = c.agentProfiles[0]?.reason ?? "checkout-unavailable";
        return <Notice key={c.checkoutId}>{c.label}: {t("machineReasons." + reason, { defaultValue: reason })}</Notice>;
      })}
      {c?.available && !c.busy && !c.clean && <Notice>{t("sessionLaunchDirtyCheckout")}</Notice>}
      <Field label={t("profile")}>
        <Select
          value={draft.profileId}
          onChange={(e) => setDraft({ ...draft, profileId: e.target.value })}
        >
          <option value="">{t("choose")}</option>
          {c?.agentProfiles.map((p) => (
            <option
              key={p.profileId}
              value={p.profileId}
              disabled={
                p.adapter !== "keryx-native-v1" || p.readiness !== "ready"
              }
            >
              {p.profileId} · {t(p.readiness === "ready" ? "ready" : "setup")}{p.reason !== "none" && ` · ${p.reason}`}
            </option>
          ))}
        </Select>
      </Field>
      {c?.available && c.agentProfiles.filter(p => p.reason !== "none").map(p => (
        <Notice key={p.profileId}>{p.profileId}: {t("machineReasons." + p.reason, { defaultValue: p.reason })}</Notice>
      ))}
      <Field label={t("title")}>
        <Input
          value={draft.title}
          maxLength={200}
          onChange={(e) => setDraft({ ...draft, title: e.target.value })}
        />
      </Field>
      <Field label={t("launchFlow")}>
        <Select value={draft.flowId} onChange={event => setDraft({ ...draft, flowId: event.target.value })}>
          <option value="">{t("choose")}</option>
          {draft.flowId && !selectedFlow && <option value={draft.flowId} disabled>{flows.data
            ? t("launchFlowGone", { title: flows.data.flows.find(flow => flow.id === draft.flowId)?.title ?? draft.flowId })
            : t("launchFlowUnchecked", { id: draft.flowId })}</option>}
          {eligible.map(flow => <option key={flow.id} value={flow.id}>{flow.title} · v{flow.version}</option>)}
        </Select>
      </Field>
      {selectedFlow && <Field label={t("launchMessage")}>
        <Textarea value={draft.firstMessage} maxLength={32768} onChange={event => setDraft({ ...draft, firstMessage: event.target.value })}/>
      </Field>}
      {c && (
        <dl className="space-y-2">
          <Definition label={t("head")}>{c.headSha}</Definition>
          <Definition label={t("policy")}>
            {profile?.policyDigest ?? "—"}
          </Definition>
          <Definition label={t("capability")}>
            {profile?.capabilityDigest ?? "—"}
          </Definition>
        </dl>
      )}
      <Feedback query={machines} />
      <Feedback query={flows} />
      <ActionFeedback action={action} />
      {blocker && <p className="text-sm text-slate-500">{t(blocker)}</p>}
      <Button disabled={!ready || action.isPending} onClick={submit}>
        {t("createSession")}
      </Button>
    </Panel>
    </div>
  );
}
export function SessionDetail({ sessionId, onNewSession }: { sessionId: string; onNewSession?: () => void }) {
  const hub = useHub();
  const { t } = useTranslation("remote");
  usePushPresence(hub.projectId, "session", sessionId);
  const query = useRemoteQuery<Control["SessionRecord"]>(
    ["session", sessionId],
    sessionPath(hub.projectId ?? "", sessionId),
  );
  return (
    <div className="session-chat-page">
      <Button
        className="session-back"
        variant="ghost"
        onClick={() => hub.navigate({ sessionId: undefined })}
      >
        <span aria-hidden="true">←</span> {t("chatBackToSessions")}
      </Button>
      <Feedback query={query} />
      {query.data && <SessionSurface key={query.data.sessionId} record={query.data} onNewSession={onNewSession} />}
    </div>
  );
}
const emptyDeliveryProofs: readonly string[] = [];

export function SessionSurface({
  record,
  onNewSession,
}: {
  record: Control["SessionRecord"];
  onNewSession?: () => void;
}) {
  const { t } = useTranslation("remote");
  const hub = useHub();
  const control = useController(record);
  const action = useRemoteAction();
  const path = sessionPath(record.projectId, record.sessionId);
  // Command outcomes are tab-local (the history endpoint carries only messages). Each keeps its
  // invocation time for display and the history cursor at invocation for placement; the first report
  // of an operation fixes both, later reports only refresh the outcome.
  const [conversation, setConversation] = useState<HTMLDivElement | null>(null);
  const restoreDraftRef = useRef<(text: string) => boolean>(null);
  const draftText = useDraftStore(state =>
    (state.drafts[messageDraftKey(hub.scopeKey, record.projectId, record.sessionId)] as MessageDraft | undefined)?.text ?? "");
  const deliveryQuery = useQuery({
    queryKey: messageDeliveriesKey(hub.scopeKey, record.projectId, record.sessionId),
    queryFn: ({ signal }) => remoteGet<MessageDeliveries>(path + "/message-deliveries", signal),
    retry: false,
    refetchInterval: query => query.state.data?.deliveries?.some(item => item.status === "hub-accepted" && !item.queued) ? 1500 : false,
  });
  const deliveries = deliveryQuery.data?.deliveries ?? [];
  const restoreText = (value: string) => restoreDraftRef.current?.(value) === true;
  const history = useSessionHistory(record);
  const messages = useMemo(() => {
    const loaded = new Map<string, Control["SessionMessage"]>();
    for (const page of history.data?.pages ?? [])
      for (const message of page.messages) loaded.set(message.messageId, message);
    return [...loaded.values()].sort((a, b) => a.historyCursor - b.historyCursor);
  }, [history.data]);
  const [deliveryProofs, setDeliveryProofs] = useDraft(
    messageDraftKey(hub.scopeKey, record.projectId, record.sessionId) + ":history-proof",
    emptyDeliveryProofs,
  );
  const currentProofs = useMemo(() => observedDeliveries(messages, deliveries), [messages, deliveries]);
  const observedOperationIds = useMemo(() => new Set([...deliveryProofs, ...currentProofs]), [deliveryProofs, currentProofs]);
  useEffect(() => {
    if (currentProofs.some(id => !deliveryProofs.includes(id))) {
      setDeliveryProofs(Array.from(observedOperationIds).slice(-120));
    }
  }, [currentProofs, deliveryProofs, observedOperationIds, setDeliveryProofs]);
  const awaitingMachine = deliveries.some(item => item.runId && !item.queued &&
    item.runId !== record.activeRunId && !observedOperationIds.has(item.operationId) &&
    (item.status === "hub-accepted" ||
      item.status === "machine-started" && record.activeRunId === null && item.afterCursor >= record.historyCursor));
  const [outcomes, setOutcomes] = useState<CommandEntry[]>([]);
  const recordOutcome = useCallback<CommandOutcomeListener>((outcome, invokedAt, anchor) => {
    setOutcomes(previous => {
      const index = previous.findIndex(item => item.outcome.operationId === outcome.operationId);
      if (index < 0) return [...previous, { outcome, invokedAt, anchor: anchor ?? Number.POSITIVE_INFINITY }];
      return previous.map((item, at) => at === index ? { ...item, outcome } : item);
    });
  }, []);
  const opening = useRemoteQuery<{ errorCode: string | null }>(
    ["opening-status",record.sessionId],path+"/opening-status",record.state==="opening",
  );
  const refused = useRemoteQuery<{ refusedEvents: { runId?: string; seq: number; kind: string; code: string; message: string; at: string }[] }>(
    ["refused-events",record.sessionId],path+"/refused-events",
  );
  const refusedEvents = refused.data?.refusedEvents ?? [];
  const openingError = record.state === "opening" ? opening.data?.errorCode : null;
  return (
    <>
    {openingError && (
      <Notice tone="error">
        {t("sessionOpeningRejected")} {t(openingError === "scope-denied" || openingError === "ad-hoc-forbidden" ? "sessionOpeningScope"
          : openingError === "workspace-conflict" ? "sessionOpeningBusy"
          : openingError === "recovery-required" ? "sessionOpeningRecovery" : "sessionOpeningNextStep")}
        {onNewSession && <Button variant="secondary" onClick={onNewSession}>{t("sessionOpeningCreateNew")}</Button>}
        <details>
          <summary>{t("sessionOpeningDetails")}</summary>
          <code>{openingError}</code>
        </details>
      </Notice>
    )}
    {refusedEvents.length > 0 && (
      <Notice tone="error">
        {t("sessionEventsRefused")}
        <details>
          <summary>{t("sessionOpeningDetails")}</summary>
          <ul>{refusedEvents.map(event => <li key={`${event.runId}:${event.kind}:${event.seq}`}><time dateTime={event.at}>{new Date(event.at).toLocaleString()}</time> <code>{event.runId ? "run " : ""}{event.kind} #{event.seq}: {event.code}</code> {event.message}</li>)}</ul>
        </details>
      </Notice>
    )}
    <SessionWorkspace
      openingRejected={!!openingError}
      record={record}
      control={control}
      history={<History record={record} outcomes={outcomes} liveRef={setConversation} query={history} messages={messages}
        deliveries={deliveries} observedOperationIds={observedOperationIds} draftText={draftText} restoreText={restoreText} deliveryQuery={deliveryQuery} />}
      conversation={conversation}
      messages={messages}
      composer={slots =>
        <MessageComposer record={record} control={control} onCommandOutcome={recordOutcome}
          awaitingMachine={awaitingMachine} restoreDraftRef={restoreDraftRef} slots={slots} />
      }
      queue={<QueueControls record={record} control={control} />}
      settings={<Settings record={record} control={control} />}
      operations={
        <>
          <Panel title={t("versions")}>
            <dl className="grid grid-cols-2 gap-3">
              <Definition label={t("sessionVersion")}>
                {record.version}
              </Definition>
              <Definition label={t("configVersion")}>
                {record.config.configVersion}
              </Definition>
              <Definition label={t("historyVersion")}>
                {record.historyVersion}
              </Definition>
              <Definition label={t("queueVersion")}>
                {record.queueVersion}
              </Definition>
            </dl>
            <div className="flex flex-wrap gap-3">
              <Button
                disabled={
                  !control.active || action.isPending || record.state === "busy"
                }
                onClick={() =>
                  control.binding &&
                  action.mutate({
                    path: path + "/resume",
                    body: {
                      expectedSessionVersion: record.version,
                      controller: control.binding,
                      expectedHistoryVersion: record.historyVersion,
                      expectedWorkspaceBaseline: record.workspaceBaseline,
                    } satisfies Control["SessionResume"],
                  })
                }
              >
                {t("resume")}
              </Button>
              <Button
                variant="secondary"
                disabled={!control.active || action.isPending}
                onClick={() =>
                  control.binding &&
                  action.mutate({
                    path: path + "/close",
                    body: {
                      expectedSessionVersion: record.version,
                      controller: control.binding,
                      mode: "when-idle",
                    } satisfies Control["SessionClose"],
                  })
                }
              >
                {t("close")}
              </Button>
            </div>
            <ActionFeedback action={action} />
          </Panel>
          <ForkSession record={record} control={control} />
        </>
      }
    />
    </>
  );
}

function useSessionHistory(record: Control["SessionRecord"]) {
  const hub = useHub();
  return useInfiniteQuery({
    queryKey: historyQueryKey(hub.scopeKey, record.projectId, record.sessionId),
    initialPageParam: "latest" as number | "latest",
    queryFn: ({ signal, pageParam }) =>
      remoteGet<Control["HistoryPage"]>(
        sessionPath(record.projectId, record.sessionId) +
          "/history?before=" +
          pageParam,
        signal,
      ),
    getNextPageParam: (page) => (page.hasMore ? page.cursor : undefined),
  });
}

function History({ record, outcomes, liveRef, query, messages, deliveries, observedOperationIds, draftText, restoreText, deliveryQuery }: {
  record: Control["SessionRecord"];
  outcomes: CommandEntry[];
  liveRef: (element: HTMLDivElement | null) => void;
  query: ReturnType<typeof useSessionHistory>;
  messages: Control["SessionMessage"][];
  deliveries: MessageDelivery[];
  observedOperationIds: ReadonlySet<string>;
  draftText: string;
  deliveryQuery: { error: unknown; data?: MessageDeliveries; refetch: () => unknown };
  restoreText: (text: string) => boolean;
}) {
  const { t } = useTranslation("remote");
  const announcedCursor = useRef<number | null>(null);
  const [announcement, setAnnouncement] = useState('');
  useEffect(() => {
    if (!query.data) return;
    const last = messages.at(-1)?.historyCursor ?? 0;
    const previous = announcedCursor.current;
    announcedCursor.current = Math.max(previous ?? 0, last);
    if (previous === null) return;
    for (let i = messages.length - 1; i >= 0 && messages[i].historyCursor > previous; i--) {
      if (messages[i].role !== 'assistant') continue;
      setAnnouncement(t('newAssistantReply', { cursor: messages[i].historyCursor }));
      break;
    }
  }, [messages, query.data, t]);
  const timeline = useMemo(() => mergeTimeline(messages, outcomes, deliveries, observedOperationIds),
    [messages, outcomes, deliveries, observedOperationIds]);
  const announcedDeliveries = useRef(new Map<string, string>());
  const [deliveryAnnouncement, setDeliveryAnnouncement] = useState({ sequence: 0, text: "" });
  useEffect(() => {
    let status: MessageDelivery["status"] | undefined;
    for (const entry of timeline) {
      if (entry.kind === "outcome" || !entry.delivery) continue;
      const item = entry.delivery;
      if (announcedDeliveries.current.get(item.operationId) === item.status) continue;
      announcedDeliveries.current.set(item.operationId, item.status);
      status = item.status;
    }
    if (status) {
      const text = t("chatDeliveryAnnouncement", { status: t("chatDeliveryStates." + status) });
      setDeliveryAnnouncement(previous => ({ sequence: previous.sequence + 1, text }));
    }
  }, [timeline, t]);
  return (
    <section className="session-transcript" aria-label={t("history")}>
      <p role="status" aria-atomic="true" className="sr-only">{announcement}</p>
      <p role="status" aria-atomic="true" className="sr-only">
        <span key={deliveryAnnouncement.sequence}>{deliveryAnnouncement.text}</span>
      </p>
      <header className="session-transcript-header">
        <h2>{t("history")}</h2>
        <span>{record.agentProfileId}</span>
      </header>
      {(query.hasNextPage || (query.data?.pages.length ?? 0) > 1) && (
        <div className="session-history-pages">
          <Button
            variant="secondary"
            aria-disabled={!query.hasNextPage || query.isFetching}
            onClick={() => {
              if (query.hasNextPage && !query.isFetching) void query.fetchNextPage();
            }}
          >
            {t(query.hasNextPage ? "olderMessages" : "noOlderMessages")}
          </Button>
        </div>
      )}
      <SessionTranscript entries={timeline} renderEntry={entry => entry.kind === "outcome"
        ? <OutcomeItem record={record} item={entry.item} />
        : entry.kind === "delivery"
          ? <DeliveryItem delivery={entry.delivery} draftText={draftText} restoreText={restoreText} />
          : <MessageItem message={entry.message} delivery={entry.delivery} />}>
        <Feedback query={query} />
        {deliveryQuery.error != null && !deliveryQuery.data && (
          <Notice>{t("chatDeliveryUnavailable")} <Button variant="secondary" onClick={() => void deliveryQuery.refetch()}>{t("common:retry")}</Button></Notice>
        )}
        {query.data?.pages.some((page) => page.gap) && (
          <Notice>{t("gap")}</Notice>
        )}
        {query.data && !timeline.length && <EmptyState>{t("empty")}</EmptyState>}
        <div ref={liveRef} tabIndex={-1} />
      </SessionTranscript>
    </section>
  );
}

function formatResult(result: unknown) {
  return typeof result === "string" ? result : JSON.stringify(result, null, 2);
}

function SessionCommandHelp({ record }: { record: Control["SessionRecord"] }) {
  const { t } = useTranslation("remote");
  // The command result is a bounded string and may truncate the catalogue JSON.
  // Use the same complete, machine-scoped catalogue as the command picker.
  const query = useRemoteQuery<Control["CommandCatalogue"]>(
    ["catalogue", record.sessionId],
    sessionPath(record.projectId, record.sessionId) + "/commands",
  );
  return <>
    <Feedback query={query} />
    {query.data?.entries.length ? <ul className="grid list-none gap-2" aria-label={t("helpCommands")}>
      {query.data.entries.map(command => <li key={command.commandName} className="min-w-0">
        <code className="font-semibold">/{command.commandName}</code>
        {command.availability !== "available" && (
          <span className="ms-2 text-xs text-slate-500">{t("helpAvailability." + command.availability)}</span>
        )}
        <p>{command.summary}</p>
      </li>)}
    </ul> : query.isSuccess && <p>{t("noCommandsFound")}</p>}
  </>;
}

const isSettled = (status: Control["CommandOutcome"]["status"]) => status === "applied" || status === "rejected";
/** One command outcome, followed through its own operation so it moves from queued to applied or rejected. */
function OutcomeItem({ record, item, ...props }: React.ComponentPropsWithRef<"li"> & { record: Control["SessionRecord"]; item: CommandEntry }) {
  const { t, i18n } = useTranslation("remote");
  // Follow the operation only until it settles: an applied or rejected record cannot change, and a live
  // query per outcome would be refetched on every invalidation for the tab's lifetime.
  const followed = useAppliedReceipt<Control["CommandOutcome"]>(record, item.outcome, receipt => isSettled(receipt.status));
  const outcome = followed.data ?? item.outcome;
  return (
    <li {...props} className="session-message system">
      <span className="session-avatar" aria-hidden="true">/</span>
      <div>
        <div className="session-message-header">
          <strong>/{outcome.commandName}</strong>
          <time dateTime={item.invokedAt}>{formatDate(item.invokedAt, i18n.language)}</time>
        </div>
        <div className="session-message-content">
          <p>{t("receiptStatuses." + outcome.status, { defaultValue: outcome.status })}</p>
          {outcome.errorCode && <p>{outcome.errorCode}</p>}
          {outcome.commandName === "help" && outcome.status === "applied"
            ? <SessionCommandHelp record={record} />
            : outcome.result !== null && <pre className="whitespace-pre-wrap break-all">{formatResult(outcome.result)}</pre>}
        </div>
      </div>
    </li>
  );
}
function MessageItem({ message, delivery, ...props }: React.ComponentPropsWithRef<"li"> & { message: Control["SessionMessage"]; delivery?: MessageDelivery }) {
  const { i18n } = useTranslation("remote");
  const hub = useHub();
  const words = useWorkspaceCopy();
  return (
    <li {...props} className={"session-message " + message.role}>
      <span className="session-avatar" aria-hidden="true">
        {message.role === "human" ? "H" : message.role === "assistant" ? "K" : "↳"}
      </span>
      <div>
        <div className="session-message-header">
          <strong>{words.role[message.role]}</strong>
          <time dateTime={message.createdAt}>{formatDate(message.createdAt, i18n.language)}</time>
        </div>
        <div className="session-message-content">
          {message.role === "assistant" ? <Markdown content={message.text} /> : message.role === "tool-summary"
            ? <details><summary>{words.role[message.role]}</summary><pre>{message.text}</pre></details>
            : <pre>{message.text}</pre>}
        </div>
        {delivery && <DeliveryStatus delivery={delivery} />}
        {message.role === "assistant" && message.runId && (
          <Button
            variant="ghost"
            onClick={() => hub.navigate({ tab: "runs", runId: message.runId ?? undefined, sessionId: undefined })}
          >
            {i18n.language.startsWith("ru") ? "Открыть запуск" : "Open run"}
          </Button>
        )}
      </div>
    </li>
  );
}


function DeliveryStatus({ delivery }: { delivery: MessageDelivery }) {
  const { t } = useTranslation("remote");
  return <p className="session-delivery-status" data-state={delivery.status}>
    {t("chatDeliveryStates." + delivery.status)}
    {delivery.queued && <> · {t("receiptStatuses.queued")}</>}
  </p>;
}

function DeliveryItem({ delivery, draftText, restoreText, ...props }: React.ComponentPropsWithRef<"li"> & {
  delivery: MessageDelivery;
  draftText: string;
  restoreText: (text: string) => boolean;
}) {
  const { t, i18n } = useTranslation("remote");
  const words = useWorkspaceCopy();
  const [feedback, setFeedback] = useState("");
  const hasDraft = !!draftText;
  const hasDifferentDraft = hasDraft && draftText !== delivery.text;
  const canRestore = delivery.status === "machine-rejected" || delivery.status === "not-delivered";
  async function copy() {
    try {
      await navigator.clipboard.writeText(delivery.text);
      setFeedback(t("chatTextCopied"));
    } catch {
      setFeedback(t("chatCopyFailed"));
    }
  }
  return <li {...props} className="session-message human" data-delivery-run={delivery.runId ?? undefined}>
    <span className="session-avatar" aria-hidden="true">H</span>
    <div>
      <div className="session-message-header">
        <strong>{words.role.human}</strong>
        <time dateTime={delivery.submittedAt}>{formatDate(delivery.submittedAt, i18n.language)}</time>
      </div>
      <div className="session-message-content"><pre>{delivery.text}</pre></div>
      <DeliveryStatus delivery={delivery} />
      {canRestore && <div className="session-delivery-actions">
        {delivery.reason && <p>{t("chatDeliveryReasons." + delivery.reason, { defaultValue: "" })}</p>}
        <Button variant="secondary" disabled={hasDraft} onClick={() => {
          setFeedback(t(restoreText(delivery.text) ? "chatTextRestored" : "chatRestoreBlocked"));
        }}>{t("chatRestoreText")}</Button>
        {(hasDifferentDraft || feedback === t("chatRestoreBlocked")) &&
          <Button variant="ghost" onClick={() => void copy()}>{t("chatCopyOriginal")}</Button>}
        {hasDifferentDraft && <p>{t("chatRestoreBlocked")}</p>}
        <p role="status" className={feedback ? undefined : "sr-only"}>{feedback}</p>
      </div>}
    </div>
  </li>;
}
