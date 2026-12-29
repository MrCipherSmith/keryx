import { Badge, Banner } from "../components/Status";
import { Button, IconButton } from "../components/Button";
import { memo, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { flowsCreate, flowsGet, type FlowCard } from "../platform/commands";
import { prLabel, relativeTime, absoluteTime, errMessage } from "../lib/format";
import { Icon } from "../components/Icon";
import { WorkspaceLayout } from "../components/workspace/WorkspaceLayout";
import { EmptyState, Kbd, overlayOpen, Spinner } from "../components/ui";
import { useToast } from "../components/Toasts";
import { FlowDetailPanel, TextFormDialog, type LinkedSession } from "./FlowDetail";
import { Menu } from "../components/Menu";
import { LANES, STATUS_LABEL, blockReason, closureLine, byUpdatedDesc, isTerminal, laneOf, matches, type LaneId } from "./model";
import { NeedsYou } from "./NeedsYou";
import { flowNeed, type FlowNeed } from "./needsYouFlows";
import { useFlowAction } from "./useFlowAction";
import type { useFlows } from "./useFlows";

type Flows = ReturnType<typeof useFlows>;

export interface FlowFilters {
  query: string;
  owner: string;
  /** Show only the flows that wait for the user for this reason (the "what waits" line sets it). */
  need?: FlowNeed | "";
  /** A new number each time something outside asks for the need filter: the board switches to its board view for it. */
  needRequest?: number;
}

const NEED_LABEL: Record<FlowNeed, string> = { blocked: "Needs you: blocked", next: "Needs you: next step" };

/** What "Discuss a new flow" puts in a new chat; the user finishes the sentence and sends it. */
export const DISCUSS_FLOW_PROMPT = "Use the flow-draft skill to discuss a new flow with me. My idea: ";

interface Props {
  cwd: string;
  navigation?: { dir: string; token: number } | null;
  onNavigationHandled?: (token: number) => void;
  filters: FlowFilters;
  onFiltersChange: (filters: FlowFilters) => void;
  onOpenIssue?: (dir: string) => void;
  flows: Flows;
  /** Sessions already linked to a flow package, newest first. */
  linkedSessions: (dir: string) => LinkedSession[];
  /** Work on a flow in a new session or in one already linked to it. */
  onOpenSession: (card: FlowCard) => void;
  /** Opens a new chat for discussing a flow before it is created. */
  onDiscuss?: () => void;
  onWorkOn: (card: FlowCard, target: "new" | string) => void;
}

const LANE_CAP = 30;
const DONE_CAP = 20;
const LIST_CAP = 150;

export function FlowsBoard({ cwd, navigation, onNavigationHandled, filters, onFiltersChange, flows, onOpenIssue, linkedSessions, onWorkOn, onOpenSession, onDiscuss }: Props) {
  const toast = useToast();
  const [creating, setCreating] = useState(false);
  const { query, owner } = filters;
  const need = filters.need ?? "";
  const [view, setView] = useState<"board" | "list">(() => {
    if (need) return "board";
    try {
      return localStorage.getItem("keryx.flows.view") === "list" ? "list" : "board";
    } catch {
      return "board";
    }
  });
  const [openDir, setOpenDir] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const mounted = useRef(false);
  const navigationRefresh = useRef<{ token: number; version: number } | null>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const q = useDeferredValue(query);

  // The Needs-you list is a board element: an outside request for the filter shows the board.
  const handledRequest = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (filters.needRequest === handledRequest.current) return;
    handledRequest.current = filters.needRequest;
    if (need) setView("board");
  }, [filters.needRequest, need]);

  useEffect(() => {
    try {
      localStorage.setItem("keryx.flows.view", view);
    } catch {
      /* per-viewer convenience only */
    }
  }, [view]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // The board stays mounted under the GitHub board modal and its own sheets: while an overlay is open, ⌘F is not ours.
      const input = search.current;
      if (input && !input.closest("[hidden]") && !e.defaultPrevented && !overlayOpen() && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        input.focus();
        input.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const owners = useMemo(() => {
    const set = new Set<string>();
    for (const c of flows.cards) if (c.owner) set.add(c.owner);
    return [...set].sort((a, b) => a.localeCompare(b));
  }, [flows.cards]);

  const visible = useMemo(
    () => flows.cards.filter((c) => matches(c, q) && (!owner || c.owner === owner) && (!need || flowNeed(c) === need)).sort(byUpdatedDesc),
    [flows.cards, q, owner, need],
  );

  const lanes = useMemo(() => {
    const map = new Map<LaneId, FlowCard[]>();
    for (const c of visible) {
      const lane = laneOf(c);
      const list = map.get(lane) ?? [];
      list.push(c);
      map.set(lane, list);
    }
    return map;
  }, [visible]);

  const broken = useMemo(() => visible.filter((c) => c.error), [visible]);
  const openCard = openDir ? flows.cards.find((c) => c.dir === openDir) ?? null : null;
  const closedCount = visible.filter((c) => laneOf(c) === "closed").length;
  const doneCount = visible.filter((c) => laneOf(c) === "done").length;
  const activeCount = visible.filter((c) => !isTerminal(c)).length;
  const boardReady = !flows.loading && !flows.error && flows.refreshedAt !== null;

  useEffect(() => {
    if (!navigation || !boardReady) return;
    if (flows.cards.some(card => card.dir === navigation.dir)) {
      navigationRefresh.current = null;
      setOpenDir(navigation.dir);
      setNotice(null);
    } else {
      const pending = navigationRefresh.current;
      if (!pending || pending.token !== navigation.token) {
        navigationRefresh.current = { token: navigation.token, version: flows.version };
        void flows.refresh();
        return;
      }
      if (pending.version === flows.version) return;
      navigationRefresh.current = null;
      setOpenDir(null);
      setNotice(`Flow ${navigation.dir} was not found.`);
    }
    onNavigationHandled?.(navigation.token);
  }, [navigation, onNavigationHandled, flows.cards, boardReady, flows.version, flows.refresh]);

  useEffect(() => {
    if (!openDir || navigation || !boardReady) return;
    if (!flows.cards.some(card => card.dir === openDir)) {
      setOpenDir(null);
      setNotice(`Flow ${openDir} was removed.`);
    }
  }, [openDir, navigation, flows.cards, boardReady]);

  return (
    <WorkspaceLayout module="flows" selectionKey={openCard ? JSON.stringify([cwd, openCard.dir]) : null} detailLabel="Flow details" onClose={() => setOpenDir(null)}
      detail={openCard ? <FlowDetailPanel key={JSON.stringify([cwd, openCard.dir])} cwd={cwd} card={openCard} onOpenIssue={onOpenIssue} version={flows.version} linked={linkedSessions(openCard.dir)} onWorkOn={target => onWorkOn(openCard, target)} onChanged={() => { if (mounted.current) void flows.refresh(); }} /> : null}
      main={<div className="flows">
      <div className="flows-toolbar">
        <div className="flows-heading">
          <h1 className="sr-only">Flows</h1>
          <span className="count-label">
            {activeCount} active · {doneCount} done{closedCount > 0 ? ` · ${closedCount} closed` : ""}
          </span>
        </div>
        <div className="search-field">
          <Icon name="search" size={14} />
          <input
            ref={search}
            type="search"
            placeholder="Search by title or #id"
            aria-label="Search flows"
            value={query}
            onChange={(e) => onFiltersChange({ ...filters, query: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Escape" && query) {
                e.stopPropagation();
                onFiltersChange({ ...filters, query: "" });
              }
            }}
          />
          <Kbd>⌘F</Kbd>
        </div>
        <select className="select-compact" value={owner} onChange={(e) => onFiltersChange({ ...filters, owner: e.target.value })} aria-label="Owner">
          <option value="">All owners</option>
          {owners.map((o) => (
            <option key={o} value={o}>
              {o}
            </option>
          ))}
        </select>
        <select className="select-compact" value={need} onChange={(e) => onFiltersChange({ ...filters, need: e.target.value as FlowNeed | "" })} aria-label="Needs you">
          <option value="">All flows</option>
          {(Object.keys(NEED_LABEL) as FlowNeed[]).map((n) => (
            <option key={n} value={n}>
              {NEED_LABEL[n]}
            </option>
          ))}
        </select>
        <div className="grow" />
        <div className="segmented" role="radiogroup" aria-label="View">
          <button role="radio" aria-checked={view === "board"} onClick={() => setView("board")} title="Board">
            <Icon name="board" size={14} /> Board
          </button>
          <button role="radio" aria-checked={view === "list"} onClick={() => setView("list")} title="List">
            <Icon name="list" size={14} /> List
          </button>
        </div>
        <IconButton onClick={() => void flows.refresh()}
          label="Refresh flows"
          title={flows.refreshedAt ? `Refreshed ${relativeTime(new Date(flows.refreshedAt).toISOString())}` : "Refresh"}
>
          {flows.loading ? <Spinner /> : <Icon name="refresh" size={15} />}
        </IconButton>
        {onDiscuss ? <Button onClick={onDiscuss}><Icon name="plus" size={14} /> Discuss a new flow</Button> : null}
      </div>

      {notice ? <div className="inline-banner tone-info" role="status">{notice}</div> : null}
      {openCard && !visible.some(card => card.dir === openCard.dir) ? <div className="inline-banner tone-info">Selected flow is outside the filter.</div> : null}
      {flows.error ? (
        <Banner tone="danger">
          <Icon name="alert" size={14} />
          <span>Could not read flows: {flows.error}</span>
          <Button size="sm" onClick={() => void flows.refresh()}>
            Try again
          </Button>
        </Banner>
      ) : null}

      {broken.length > 0 ? (
        <Banner tone="warn">
          <Icon name="alert" size={14} />
          <span>
            {broken.length} flow{broken.length > 1 ? "s" : ""} could not be read. They are shown with a{" "}
            <strong>Unreadable</strong> badge.
          </span>
        </Banner>
      ) : null}

      {flows.empty && !flows.loading && !flows.error ? (
        <EmptyState icon="board" title="No flows in this project" actions={<>
          {onDiscuss ? <Button variant="primary" onClick={onDiscuss}>Discuss a new flow</Button> : null}
          <Button variant={onDiscuss ? undefined : "primary"} onClick={() => setCreating(true)}>
            <Icon name="plus" size={14} /> Create flow
          </Button>
        </>} />
      ) : visible.length === 0 && !flows.loading && flows.cards.length > 0 ? (
        <EmptyState icon="search" title="No flows match">
          <Button onClick={() => onFiltersChange({ query: "", owner: "", need: "" })}
>
            Clear filters
          </Button>
        </EmptyState>
      ) : view === "board" ? (
        <>
        <NeedsYou cards={visible} onOpen={setOpenDir} />
        <Board cwd={cwd} onChanged={() => { if (mounted.current) void flows.refresh(); }} onOpenSession={onOpenSession} lanes={lanes} onOpen={setOpenDir} openDir={openDir} loading={flows.loading && flows.cards.length === 0} />
        </>
      ) : (
        <ListView onOpenSession={onOpenSession} cards={visible} onOpen={setOpenDir} openDir={openDir} />
      )}

      {creating ? (
        <TextFormDialog
          title="Create flow"
          icon="board"
          label="Title"
          submit="Create flow"
          onCancel={() => setCreating(false)}
          onSubmit={async title => {
            try {
              const result = await flowsCreate(cwd, title.trim());
              if (!result.ok) throw new Error(result.stderr.trim() || result.stdout.trim() || "The command failed.");
              setCreating(false);
              onFiltersChange({ query: "", owner: "", need: "" });
              await flows.refresh();
            } catch (e) {
              toast({ level: "error", title: "Could not create flow", body: errMessage(e) });
            }
          }}
        />
      ) : null}
    </div>} />
  );
}

function Board({
  cwd,
  onChanged,
  lanes,
  onOpen,
  onOpenSession,
  openDir,
  loading,
}: {
  cwd: string;
  onChanged: () => void;
  lanes: Map<LaneId, FlowCard[]>;
  onOpen: (dir: string) => void;
  onOpenSession: Props["onOpenSession"];
  openDir: string | null;
  loading: boolean;
}) {
  const other = lanes.get("other") ?? [];
  const all = [...LANES.map((l) => ({ id: l.id as LaneId, label: l.label })), ...(other.length ? [{ id: "other" as LaneId, label: "Other" }] : [])];
  return (
    <div className="board" role="list" aria-label="Flow lanes">
      {all.map((l) => (
        <Lane key={l.id} cwd={cwd} onChanged={onChanged} id={l.id} label={l.label} cards={lanes.get(l.id) ?? []} onOpen={onOpen} onOpenSession={onOpenSession} openDir={openDir} loading={loading} />
      ))}
    </div>
  );
}

function Lane({
  cwd,
  onChanged,
  id,
  label,
  cards,
  onOpen,
  onOpenSession,
  openDir,
  loading,
}: {
  cwd: string;
  onChanged: () => void;
  id: LaneId;
  label: string;
  cards: FlowCard[];
  onOpen: (dir: string) => void;
  onOpenSession: Props["onOpenSession"];
  openDir: string | null;
  loading: boolean;
}) {
  const isDone = isTerminal({ status: id });
  const [collapsed, setCollapsed] = useState(isDone);
  const [limit, setLimit] = useState(isDone ? DONE_CAP : LANE_CAP);
  const shown = cards.slice(0, limit);

  if (collapsed) {
    return (
      <section className="lane lane-collapsed" role="listitem" aria-label={`${label}, ${cards.length} flows, collapsed`}>
        <button className="lane-expand" onClick={() => setCollapsed(false)} title={`Show ${label}`}>
          <span className={`lane-dot lane-${id}`} />
          <span className="lane-vertical">{label}</span>
          <span className="lane-count">{cards.length}</span>
        </button>
      </section>
    );
  }

  return (
    <section className="lane" role="listitem" aria-label={`${label}, ${cards.length} flows`}>
      <header className="lane-head">
        <span className={`lane-dot lane-${id}`} />
        <h2>{label}</h2>
        <span className="lane-count">{cards.length}</span>
        <div className="grow" />
        {isDone ? (
          <IconButton size="sm" onClick={() => setCollapsed(true)} label={`Collapse ${label}`} title="Collapse">
            <Icon name="chevronRight" size={14} />
          </IconButton>
        ) : null}
      </header>
      <div className="lane-body">
        {loading ? (
          <>
            <div className="card-skeleton" />
            <div className="card-skeleton" />
          </>
        ) : cards.length === 0 ? (
          <div className="lane-empty">Nothing here</div>
        ) : (
          shown.map((c) => <FlowCardView key={c.dir} cwd={cwd} onChanged={onChanged} card={c} onOpen={onOpen} onOpenSession={onOpenSession} selected={c.dir === openDir} />)
        )}
        {cards.length > limit ? (
          <button className="lane-more" onClick={() => setLimit((n) => n + (isDone ? DONE_CAP : LANE_CAP))}>
            Show {Math.min(cards.length - limit, isDone ? DONE_CAP : LANE_CAP)} more of {cards.length - limit}
          </button>
        ) : null}
      </div>
    </section>
  );
}

const FlowCardView = memo(function FlowCardView({
  cwd,
  onChanged,
  card,
  onOpen,
  onOpenSession,
  selected,
}: {
  cwd: string;
  onChanged: () => void;
  card: FlowCard;
  onOpen: (dir: string) => void;
  onOpenSession: Props["onOpenSession"];
  selected: boolean;
}) {
  const pct = card.tasksTotal > 0 ? Math.round((card.tasksDone / card.tasksTotal) * 100) : 0;
  const allAc = card.acTotal > 0 && card.acConfirmed >= card.acTotal;
  return (
    <article className={`flow-card${card.blocked ? " is-blocked" : ""}${card.error ? " is-broken" : ""}${selected ? " is-selected" : ""}`}>
    <button type="button" className="flow-card-main" onClick={event => { event.currentTarget.focus(); onOpen(card.dir); }} aria-current={selected ? "true" : undefined} title={card.title}>
      <div className="flow-card-top">
        <span className="flow-id">#{card.id}</span>
        {card.error ? <Badge tone="danger">Unreadable</Badge> : null}
        {card.completionExceptions ? <Badge tone="warn" title="Completed with recorded exceptions">Exceptions</Badge> : null}
        {card.status === "closed" ? <Badge tone="neutral" title={closureLine(card) ?? undefined}>{`Closed · ${card.closureKind ?? "unknown"}`}</Badge> : null}
        <span className="grow" />
        <time className="flow-time" dateTime={card.updatedAt ?? undefined} title={absoluteTime(card.updatedAt)}>
          {relativeTime(card.updatedAt)}
        </time>
      </div>
      <div className="flow-title">{card.title}</div>
      {card.error ? <div className="flow-error">{card.error}</div> : null}
      {card.tasksTotal > 0 ? (
        <div className="flow-progress" aria-label={`${card.tasksDone} of ${card.tasksTotal} tasks done`}>
          <div className="progress">
            <div className="progress-fill" style={{ width: `${pct}%` }} />
          </div>
          <span className="flow-progress-label">
            {card.tasksDone}/{card.tasksTotal}
          </span>
        </div>
      ) : null}
      <div className="flow-meta">
        {card.acTotal > 0 ? (
          <span className={`meta-item${allAc ? " is-ok" : ""}`} title={`${card.acConfirmed} of ${card.acTotal} acceptance criteria confirmed`}>
            <Icon name="shieldCheck" size={13} />
            {card.acConfirmed}/{card.acTotal} AC
          </span>
        ) : null}
        {card.owner ? (
          <span className="meta-item" title={`Owner: ${card.owner}`}>
            <Icon name="user" size={13} />
            <span className="truncate">{card.owner}</span>
          </span>
        ) : null}
        {card.prUrl ? (
          <span className="chip chip-pr" title={card.prUrl}>
            <Icon name="pr" size={12} />
            {prLabel(card.prUrl)}
          </span>
        ) : null}
      </div>
    </button>
    <div className="card-actions">
      {card.blocked ? <BlockedBadge cwd={cwd} card={card} onChanged={onChanged} /> : null}
      {card.status === "closed" ? null : <FlowSessionButton card={card} onOpenSession={onOpenSession} />}
    </div>
    </article>
  );
});

/** What the popover knows about the block reason: still reading, read (null: none recorded), or the read failed. */
type Reason = { status: "loading" } | { status: "ok"; text: string | null } | { status: "error" };

/**
 * The Blocked badge as a button: it opens a small popover with the block reason and the one way out, Unblock,
 * run by the same action runner as the detail panel (one action at a time per flow). The board stays a read-only projection otherwise.
 */
function BlockedBadge({ cwd, card, onChanged }: { cwd: string; card: FlowCard; onChanged: () => void }) {
  const { run, busy } = useFlowAction(cwd, card.dir, card.id, onChanged);
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState<Reason>({ status: "loading" });
  const alive = useRef(true);
  const generation = useRef(0);
  useEffect(() => () => { alive.current = false; }, []);

  const close = () => { generation.current++; setOpen(false); };
  const toggle = () => {
    if (open) { close(); return; }
    const request = ++generation.current;
    setOpen(true);
    setReason({ status: "loading" });
    const current = () => alive.current && request === generation.current;
    flowsGet(cwd, card.dir).then(
      d => { if (current()) setReason({ status: "ok", text: blockReason(d.journal) }); },
      () => { if (current()) setReason({ status: "error" }); },
    );
  };

  const reasonText = reason.status === "loading" ? "Loading the reason…"
    : reason.status === "error" ? "Could not read the reason. Open the flow for details."
      : reason.text ?? "No reason recorded.";
  // The menu's name carries the reason, so a screen reader announces it when the menu opens (focus lands on Unblock).
  const label = reason.status === "loading" ? `Flow #${card.id} is blocked` : `Flow #${card.id} is blocked. ${reasonText}`;

  return (
    <>
      <button type="button" ref={setAnchor} className="badge-button" aria-haspopup="menu" aria-expanded={open}
        title="Why is this flow blocked?" onClick={event => { event.stopPropagation(); toggle(); }}>
        <Badge tone="danger">Blocked</Badge>
      </button>
      {open ? (
        <Menu anchor={anchor} label={label} width={300} onClose={close} describeByHeader
          items={[
            { kind: "header", id: "reason", label: reasonText },
            { id: "unblock", label: "Unblock", icon: "circleCheck", description: "Return the flow to the state it was blocked from.", disabled: busy !== null,
              onSelect: () => void run({ type: "unblock" }, "Flow unblocked") },
          ]} />
      ) : null}
    </>
  );
}

function FlowSessionButton({ card, onOpenSession }: { card: FlowCard; onOpenSession: Props["onOpenSession"] }) {
  const label = `Open flow #${card.id} in Sessions`;
  return <IconButton type="button" title={label} label={label}
    onClick={event => { event.stopPropagation(); onOpenSession(card); }}><Icon name="chat" size={15} /></IconButton>;
}

function ListView({ cards, onOpen, openDir, onOpenSession }: { cards: FlowCard[]; onOpen: (dir: string) => void; openDir: string | null; onOpenSession: Props["onOpenSession"] }) {
  const [limit, setLimit] = useState(LIST_CAP);
  return (
    <div className="flow-list-wrap">
      <table className="flow-list">
        <thead>
          <tr>
            <th className="col-id">#</th>
            <th>Title</th>
            <th className="col-status">Status</th>
            <th className="col-num">Tasks</th>
            <th className="col-num">AC</th>
            <th className="col-owner">Owner</th>
            <th className="col-pr">PR</th>
            <th className="col-time">Updated</th>
            <th className="col-actions"><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {cards.slice(0, limit).map((c) => (
            <tr
              key={c.dir}
              className={c.dir === openDir ? "is-selected" : undefined}
              onClick={event => { event.currentTarget.focus(); onOpen(c.dir); }}
              onKeyDown={(e) => {
                if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
                  e.preventDefault();
                  onOpen(c.dir);
                }
              }}
              aria-current={c.dir === openDir ? "true" : undefined}
              tabIndex={0}
            >
              <td className="col-id mono">{c.id}</td>
              <td className="col-title">
                <span className="truncate">{c.title}</span>
                {c.error ? <Badge tone="danger">Unreadable</Badge> : null}
              </td>
              <td className="col-status">
                <StatusPill card={c} />
              </td>
              <td className="col-num">{c.tasksTotal ? `${c.tasksDone}/${c.tasksTotal}` : "—"}</td>
              <td className="col-num">{c.acTotal ? `${c.acConfirmed}/${c.acTotal}` : "—"}</td>
              <td className="col-owner">
                <span className="truncate">{c.owner ?? "—"}</span>
              </td>
              <td className="col-pr">{c.prUrl ? prLabel(c.prUrl) : "—"}</td>
              <td className="col-time" title={absoluteTime(c.updatedAt)}>
                {relativeTime(c.updatedAt)}
              </td>
              <td className="col-actions">{c.status === "closed" ? null : <FlowSessionButton card={c} onOpenSession={onOpenSession} />}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {cards.length > limit ? (
        <button className="lane-more" onClick={() => setLimit((n) => n + LIST_CAP)}>
          Show {Math.min(LIST_CAP, cards.length - limit)} more of {cards.length - limit}
        </button>
      ) : null}
    </div>
  );
}

export function StatusPill({ card }: { card: FlowCard }) {
  if (card.status === "closed") return <span className="pill pill-closed" title={closureLine(card) ?? undefined}>{`Closed · ${card.closureKind ?? "unknown"}`}</span>;
  if (card.blocked) return <span className="pill pill-blocked">Blocked</span>;
  return <span className={`pill pill-${card.status}`}>{STATUS_LABEL[card.status] ?? card.status}</span>;
}
