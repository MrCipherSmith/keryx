// Subagent inspector (flow 162). Presentation only: the store owns session
// state, and the caller passes the modal host (the Work card embeds it).

import {
  formatSubagentMeta,
  formatSubagentWork,
  type SubagentSession,
  type SubagentSessionStore,
  type SubagentStoreHint,
} from "./subagent-session";

export const SUBAGENT_INSPECTOR_FOOTER = [
  { key: "←/→", label: "tabs" },
  { key: "esc", label: "close" },
] as const;

export type ModalTab = { id: string; label: string };

export type OpenModalInput = {
  title: string;
  tabs: readonly ModalTab[];
  initialTab?: string;
  footer?: readonly { key: string; label: string }[];
  renderTab: (tabId: string, body: unknown) => void | (() => void);
  onClose?: () => void;
};

export type ModalHandle = {
  close(): void;
  setTab(id: string): void;
  activeTab(): string;
};

export type OpenModalFn = (otui: unknown, chrome: unknown, input: OpenModalInput) => ModalHandle | undefined;

export type PresentSubagentInspectorOptions = {
  store: SubagentSessionStore;
  id: string;
  renderer?: unknown;
};

type TextNode = { content: string };

type OtuiLike = {
  TextRenderable?: new (renderer: unknown, opts: { id: string; content: string; onMouseDown?: () => void }) => TextNode;
  ScrollBoxRenderable?: new (
    renderer: unknown,
    opts: {
      id: string;
      flexGrow?: number;
      minHeight?: number;
      scrollY?: boolean;
      stickyScroll?: boolean;
      stickyStart?: string;
      contentOptions?: { flexDirection: string };
    },
  ) => { content?: { add?: (child: unknown) => void }; add?: (child: unknown) => void };
};

function paintContent(otui: unknown, renderer: unknown, body: unknown, content: string): TextNode | undefined {
  if (otui === undefined || otui === null || body === undefined || body === null) {
    return undefined;
  }
  const parent = body as { add?: (child: unknown) => void };
  const textCtor = (otui as OtuiLike).TextRenderable;
  if (parent.add === undefined || textCtor === undefined) {
    return undefined;
  }
  const scrollCtor = (otui as OtuiLike).ScrollBoxRenderable;
  let target: { add?: (child: unknown) => void } = parent;
  if (scrollCtor !== undefined) {
    const scroll = new scrollCtor(renderer, {
      id: "subagent-inspector-scroll",
      flexGrow: 1,
      minHeight: 0,
      scrollY: true,
      stickyScroll: true,
      stickyStart: "bottom",
      contentOptions: { flexDirection: "column" },
    });
    parent.add(scroll);
    if (scroll.content !== undefined) {
      target = scroll.content;
    }
  }
  if (target.add === undefined) {
    return undefined;
  }
  const node = new textCtor(renderer, { id: "subagent-inspector-body", content });
  target.add(node);
  return node;
}

export function inspectorTitle(session: SubagentSession): string {
  const model = session.model !== undefined && session.model.length > 0 ? ` · ${session.model}` : "";
  return `${session.label}${model}`;
}

export function presentSubagentInspector(
  openModalFn: OpenModalFn,
  otui: unknown,
  chrome: unknown,
  options: PresentSubagentInspectorOptions,
): ModalHandle | undefined {
  const session = options.store.get(options.id);
  if (session === undefined) {
    return undefined;
  }

  let workNode: TextNode | undefined;
  let metaNode: TextNode | undefined;
  // eslint-disable-next-line prefer-const -- Assigned after modal setup so synchronously invoked callbacks safely observe undefined instead of a const TDZ.
  let unsubscribe: (() => void) | undefined;

  const GONE_TEXT = "Subagent is gone.";

  const refresh = (hint?: SubagentStoreHint): void => {
    // A bulk `clear()` (wildcard id "*") must still refresh THIS inspector —
    // it is exactly the case where the tracked subagent may have just been
    // dropped out from under an already-open modal.
    if (hint !== undefined && hint.id !== "*" && hint.id !== options.id) {
      return;
    }
    const current = options.store.get(options.id);
    if (current === undefined) {
      // Same fallback text `renderTab` paints on initial open when the
      // session is already gone — update the mounted nodes in place instead
      // of leaving them frozen on stale content from before it vanished.
      if (workNode !== undefined) {
        workNode.content = GONE_TEXT;
      }
      if (metaNode !== undefined) {
        metaNode.content = GONE_TEXT;
      }
      return;
    }
    if (workNode !== undefined) {
      workNode.content = formatSubagentWork(current);
    }
    if (metaNode !== undefined) {
      metaNode.content = formatSubagentMeta(current);
    }
  };

  const handle = openModalFn(otui, chrome, {
    title: inspectorTitle(session),
    tabs: [
      { id: "work", label: "Work" },
      { id: "meta", label: "Meta" },
    ],
    initialTab: "work",
    footer: SUBAGENT_INSPECTOR_FOOTER,
    renderTab: (tabId, body) => {
      const renderer = options.renderer ?? (chrome as { renderer?: unknown } | undefined)?.renderer;
      const current = options.store.get(options.id);
      if (current === undefined) {
        paintContent(otui, renderer, body, "Subagent is gone.");
        return;
      }
      if (tabId === "meta") {
        metaNode = paintContent(otui, renderer, body, formatSubagentMeta(current));
        return;
      }
      workNode = paintContent(otui, renderer, body, formatSubagentWork(current));
    },
    onClose: () => {
      unsubscribe?.();
    },
  });
  if (handle === undefined) {
    return undefined;
  }
  unsubscribe = options.store.subscribe(refresh);
  return handle;
}

