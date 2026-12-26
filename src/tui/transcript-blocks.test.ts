import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { segmentMarkdown, tokenizeCodeLine, type CodeTokenKind } from "../lib/md-blocks";
import {
  clearTranscriptChildren,
  createAssistantMessageStream,
  createBlockNavController,
  createBlockRegistry,
  createSegmentView,
  createStreamSegmenter,
  diffChunks,
  markdownToChunks,
  payloadChunks,
  revealScrollTop,
  EVICTED_BLOCK_TEXT,
  TRUNCATED_BLOCK_NOTICE,
  UNKNOWN_BLOCK_TEXT,
  type BlockRegistry,
} from "./transcript-blocks";

// flow 109 / T2 — RED phase. `src/tui/transcript-blocks.ts` does not exist yet.
// Registry half only: pure state machine, no `@opentui/core` import at any
// level (not even a type import) so this file runs without the optional dep.

type BlockInput = {
  kind: string;
  summary: string;
  fullText: string;
  lineCount: number;
};

function block(n: number, overrides: Partial<BlockInput> = {}): BlockInput {
  return {
    kind: "tool",
    summary: `summary ${n}`,
    fullText: `full text ${n}`,
    lineCount: n,
    ...overrides,
  };
}

type FakeChunk = { text: string; fg?: string; bg?: string; bold?: boolean; dim?: boolean };
const transcriptPalette = {
  prose: "#d0d0d0",
  heading: "#aabbd0",
  emphasis: "#d8d8d8",
  inlineCode: "#c0c8d0",
  inlineCodeBackground: "#20252a",
  blockMeta: "#777777",
  tableHeader: "#c0c8d0",
  tableBorder: "#667788",
  codePlain: "#c8c8c8",
  codeComment: "#7f8790",
  codeString: "#9fbd91",
  codeNumber: "#c4aa7a",
  codeKeyword: "#91a9c4",
  diffContext: "#c8c8c8",
  diffMeta: "#7f8790",
  diffHunk: "#91a9c4",
  diffAdd: "#9fbd91",
  diffDelete: "#c69a9f",
  diffAddBackground: "#17251b",
  diffDeleteBackground: "#29191c",
};

function fakeStyle(textOrChunk: string | FakeChunk, patch: Omit<FakeChunk, "text">): FakeChunk {
  const chunk = typeof textOrChunk === "string" ? { text: textOrChunk } : textOrChunk;
  return { ...chunk, ...patch };
}

class FakeStyledText {
  constructor(readonly chunks: FakeChunk[]) {}
}

class FakeTextRenderable {
  content: unknown;
  constructor(_renderer: unknown, readonly options: { content?: unknown }) {
    this.content = options.content;
  }
  destroyRecursively(): void {}
}

class FakeTextTableRenderable {
  constructor(_renderer: unknown, readonly options: Record<string, unknown>) {}
  destroyRecursively(): void {}
}

function fakeOtui(): Record<string, unknown> {
  return {
    stringToStyledText: (text: string) => new FakeStyledText([{ text }]),
    StyledText: FakeStyledText,
    TextRenderable: FakeTextRenderable,
    TextTableRenderable: FakeTextTableRenderable,
    fg: (color: string) => (value: string | FakeChunk) => fakeStyle(value, { fg: color }),
    bg: (color: string) => (value: string | FakeChunk) => fakeStyle(value, { bg: color }),
    bold: (value: string | FakeChunk) => fakeStyle(value, { bold: true }),
    dim: (value: string | FakeChunk) => fakeStyle(value, { dim: true }),
    cyan: (value: string | FakeChunk) => fakeStyle(value, { fg: "#00ffff" }),
    green: (value: string | FakeChunk) => fakeStyle(value, { fg: "#00ff00" }),
    yellow: (value: string | FakeChunk) => fakeStyle(value, { fg: "#ffff00" }),
    red: (value: string | FakeChunk) => fakeStyle(value, { fg: "#ff0000" }),
  };
}

function fakeChunks(chunks: unknown[]): FakeChunk[] {
  return chunks as FakeChunk[];
}

describe("theme-aware transcript chunks", () => {
  test("prose, headings, emphasis, and inline code use semantic palette roles", () => {
    const chunks = fakeChunks(markdownToChunks(
      fakeOtui() as never,
      "# Heading\nplain **strong** and `inline`",
      transcriptPalette as never,
    ));
    expect(chunks.find((chunk) => chunk.text === "Heading")?.fg).toBe(transcriptPalette.heading);
    expect(chunks.find((chunk) => chunk.text === "plain ")?.fg).toBe(transcriptPalette.prose);
    expect(chunks.find((chunk) => chunk.text === "strong")?.fg).toBe(transcriptPalette.emphasis);
    expect(chunks.find((chunk) => chunk.text === "inline")).toMatchObject({
      fg: transcriptPalette.inlineCode,
      bg: transcriptPalette.inlineCodeBackground,
    });
  });

  test("a code chunk covers a whole run of one colour, so chunks do not grow with words", () => {
    const paint = (source: string): FakeChunk[] =>
      fakeChunks(payloadChunks(fakeOtui() as never, source, "ts", transcriptPalette as never));
    expect(paint("a.b(c, d);\n\n  e = f + g;\n".repeat(200))).toHaveLength(1);

    const source = "const a = `x`; // note\n\n\treturn a.b(42, 'y') + 1.5;\r\nif (c) d();";
    const colorOf: Record<CodeTokenKind, string> = {
      plain: transcriptPalette.codePlain,
      comment: transcriptPalette.codeComment,
      string: transcriptPalette.codeString,
      number: transcriptPalette.codeNumber,
      keyword: transcriptPalette.codeKeyword,
    };
    const perCharacter = (chunks: FakeChunk[]): string[] =>
      chunks.flatMap((chunk) => [...chunk.text].map((ch) => `${ch} ${chunk.fg}`));
    const expected = source.replace("\r", "").split("\n").flatMap((line, i): FakeChunk[] => [
      ...(i > 0 ? [{ text: "\n", fg: colorOf.plain }] : []),
      ...tokenizeCodeLine(line, "ts").map((token) => ({ text: token.text, fg: colorOf[token.kind] })),
    ]);
    expect(perCharacter(paint(source))).toEqual(perCharacter(expected));
  });

  test("code tokens use restrained semantic roles instead of fixed ANSI colors", () => {
    const chunks = fakeChunks(payloadChunks(
      fakeOtui() as never,
      "const answer = 42; // note",
      "ts",
      transcriptPalette as never,
    ));
    expect(chunks.find((chunk) => chunk.text === "const")?.fg).toBe(transcriptPalette.codeKeyword);
    expect(chunks.find((chunk) => chunk.text === "42")?.fg).toBe(transcriptPalette.codeNumber);
    expect(chunks.find((chunk) => chunk.text.includes("// note"))?.fg).toBe(transcriptPalette.codeComment);
    expect(chunks.every((chunk) => !["#00ffff", "#00ff00", "#ffff00"].includes(chunk.fg ?? ""))).toBe(true);
  });

  test("diff styling keeps visible prefixes and adds semantic foreground and soft background cues", () => {
    const chunks = fakeChunks(diffChunks(
      fakeOtui() as never,
      "--- a/file.ts\n+++ b/file.ts\n@@ -1 +1 @@\n-old\n+new\n context",
      transcriptPalette as never,
    ));
    expect(chunks.map((chunk) => chunk.text).join("")).toContain("@@ -1 +1 @@\n-old\n+new");
    expect(chunks.find((chunk) => chunk.text === "+new")).toMatchObject({
      fg: transcriptPalette.diffAdd,
      bg: transcriptPalette.diffAddBackground,
    });
    expect(chunks.find((chunk) => chunk.text === "-old")).toMatchObject({
      fg: transcriptPalette.diffDelete,
      bg: transcriptPalette.diffDeleteBackground,
    });
    expect(chunks.find((chunk) => chunk.text.startsWith("@@"))?.fg).toBe(transcriptPalette.diffHunk);
  });

  test("text fences preserve whitespace and Markdown punctuation verbatim", () => {
    const source = "  # literal heading\n\t* literal bullet\n  `literal code`";
    const rendered = fakeChunks(payloadChunks(
      fakeOtui() as never,
      source,
      "text",
      transcriptPalette as never,
    )).map((chunk) => chunk.text).join("");
    expect(rendered).toBe(source);
  });
});

test("Markdown tables mount a TextTableRenderable while surrounding prose remains text", () => {
  const otui = fakeOtui();
  const children: unknown[] = [];
  const parent = {
    width: 28,
    add: (child: unknown) => children.push(child),
    remove: (child: unknown) => {
      const index = children.indexOf(child);
      if (index >= 0) children.splice(index, 1);
    },
  };
  const view = createSegmentView(
    otui as never,
    {} as never,
    parent as never,
    { kind: "text", text: "Before\n\n| Name | Value |\n| --- | ---: |\n| alpha beta gamma | 42 |\n\nAfter" },
  );
  expect(children.some((child) => child instanceof FakeTextTableRenderable)).toBe(true);
  expect(children.filter((child) => child instanceof FakeTextRenderable).length).toBeGreaterThanOrEqual(2);
  view.destroy();
  expect(children).toEqual([]);
});

// --- registration & per-block collapse (AC2) -------------------------------

describe("createBlockRegistry: registration and collapse", () => {
  test("register returns a distinct id per block and list() keeps registration order", () => {
    const registry = createBlockRegistry();
    const ids = [registry.register(block(1)), registry.register(block(2)), registry.register(block(3))];

    expect(new Set(ids).size).toBe(3);
    expect(registry.list().map((b) => b.id)).toEqual(ids);
    expect(registry.list().map((b) => b.summary)).toEqual(["summary 1", "summary 2", "summary 3"]);
  });

  test("a newly registered block starts collapsed and retains its payload", () => {
    const registry = createBlockRegistry();
    const id = registry.register(block(1, { kind: "thought", lineCount: 14 }));
    const state = registry.get(id);

    expect(state?.collapsed).toBe(true);
    expect(state?.retained).toBe(true);
    expect(state?.kind).toBe("thought");
    expect(state?.lineCount).toBe(14);
    expect(state?.fullText).toBe("full text 1");
  });

  test("AC2: toggling one block leaves every other block's collapsed state untouched", () => {
    const registry = createBlockRegistry();
    const [a, b, c] = [registry.register(block(1)), registry.register(block(2)), registry.register(block(3))];

    registry.toggle(b);

    expect(registry.get(a)?.collapsed).toBe(true);
    expect(registry.get(b)?.collapsed).toBe(false);
    expect(registry.get(c)?.collapsed).toBe(true);
  });

  test("AC2: toggling the same block twice returns it to the original state", () => {
    const registry = createBlockRegistry();
    const id = registry.register(block(1));

    registry.toggle(id);
    expect(registry.get(id)?.collapsed).toBe(false);
    registry.toggle(id);
    expect(registry.get(id)?.collapsed).toBe(true);
  });

  test("get() and toggle() on an unknown id are inert", () => {
    const registry = createBlockRegistry();
    const id = registry.register(block(1));

    expect(registry.get("no-such-block")).toBeUndefined();
    expect(() => registry.toggle("no-such-block")).not.toThrow();
    expect(registry.get(id)?.collapsed).toBe(true);
    expect(registry.list()).toHaveLength(1);
  });

  test("clear() drops every block and the focus so a new session starts empty", () => {
    const registry = createBlockRegistry();
    registry.register(block(1));
    registry.register(block(2));
    expect(registry.list()).toHaveLength(2);
    expect(registry.focused()).toBeDefined();

    registry.clear();
    expect(registry.list()).toEqual([]);
    expect(registry.focused()).toBeUndefined();
    expect(registry.retainedChars()).toBe(0);

    const next = registry.register(block(3));
    expect(registry.list().map((b) => b.id)).toEqual([next]);
  });

  test("onEvict reports every payload dropped by a register", () => {
    const dropped: string[][] = [];
    const registry = createBlockRegistry({
      maxBlocks: 1,
      onEvict: (blocks) => {
        dropped.push(blocks.map((b) => b.id));
      },
    });
    const first = registry.register(block(1));
    expect(dropped).toEqual([]);
    registry.register(block(2));
    expect(dropped).toEqual([[first]]);
    expect(registry.get(first)?.retained).toBe(false);
  });
});

// --- focus movement --------------------------------------------------------

describe("createBlockRegistry: focus", () => {
  test("an empty registry has no focused block and focus moves are no-ops", () => {
    const registry = createBlockRegistry();

    expect(registry.focused()).toBeUndefined();
    expect(registry.focusNext()).toBeUndefined();
    expect(registry.focusPrev()).toBeUndefined();
  });

  test("the first registration takes focus", () => {
    const registry = createBlockRegistry();
    const first = registry.register(block(1));
    registry.register(block(2));

    expect(registry.focused()?.id).toBe(first);
  });

  test("focusNext walks forward and clamps at the last block", () => {
    const registry = createBlockRegistry();
    const [a, b, c] = [registry.register(block(1)), registry.register(block(2)), registry.register(block(3))];

    expect(registry.focused()?.id).toBe(a);
    expect(registry.focusNext()?.id).toBe(b);
    expect(registry.focusNext()?.id).toBe(c);
    expect(registry.focusNext()?.id).toBe(c);
    expect(registry.focused()?.id).toBe(c);
  });

  test("focusPrev walks backward and clamps at the first block", () => {
    const registry = createBlockRegistry();
    const [a, b, c] = [registry.register(block(1)), registry.register(block(2)), registry.register(block(3))];

    registry.focusNext();
    registry.focusNext();
    expect(registry.focused()?.id).toBe(c);
    expect(registry.focusPrev()?.id).toBe(b);
    expect(registry.focusPrev()?.id).toBe(a);
    expect(registry.focusPrev()?.id).toBe(a);
    expect(registry.focused()?.id).toBe(a);
  });

  test("focus moves never return undefined while at least one block exists", () => {
    const registry = createBlockRegistry();
    registry.register(block(1));

    expect(registry.focusPrev()).toBeDefined();
    expect(registry.focusNext()).toBeDefined();
    expect(registry.focused()).toBeDefined();
  });

  test("focus stays on the same block id when a new block is registered", () => {
    const registry = createBlockRegistry();
    registry.register(block(1));
    const b = registry.register(block(2));
    registry.focusNext();
    expect(registry.focused()?.id).toBe(b);

    registry.register(block(3));
    expect(registry.focused()?.id).toBe(b);

    registry.register(block(4));
    expect(registry.focused()?.id).toBe(b);
  });
});

// --- bounded retention (AC8) ----------------------------------------------

describe("createBlockRegistry: bounded retention (AC8)", () => {
  test("default options retain a handful of blocks", () => {
    const registry = createBlockRegistry();
    const ids = [1, 2, 3, 4, 5].map((n) => registry.register(block(n)));

    for (const id of ids) {
      expect(registry.get(id)?.retained).toBe(true);
      expect(registry.get(id)?.fullText).toBe(`full text ${registry.get(id)?.lineCount}`);
    }
  });

  test("maxBlocks: a third registration evicts the oldest block's fullText but keeps its metadata", () => {
    const registry = createBlockRegistry({ maxBlocks: 2 });
    const [a, b, c] = [registry.register(block(1)), registry.register(block(2)), registry.register(block(3))];

    const oldest = registry.get(a);
    expect(oldest).toBeDefined();
    expect(oldest?.id).toBe(a);
    expect(oldest?.retained).toBe(false);
    expect(oldest?.fullText).toBeUndefined();
    expect(oldest?.summary).toBe("summary 1");
    expect(oldest?.kind).toBe("tool");
    expect(oldest?.lineCount).toBe(1);

    expect(registry.get(b)?.retained).toBe(true);
    expect(registry.get(b)?.fullText).toBe("full text 2");
    expect(registry.get(c)?.retained).toBe(true);
    expect(registry.get(c)?.fullText).toBe("full text 3");
  });

  test("maxBlocks: evicted blocks stay addressable in list()", () => {
    const registry = createBlockRegistry({ maxBlocks: 2 });
    const ids = [registry.register(block(1)), registry.register(block(2)), registry.register(block(3))];

    expect(registry.list().map((b) => b.id)).toEqual(ids);
    expect(registry.list().map((b) => b.retained)).toEqual([false, true, true]);
  });

  test("maxRetainedChars: the oldest block is evicted once the total retained text exceeds the cap", () => {
    // Each fullText below is 8 chars; a cap of 10 admits exactly one at a time.
    const registry = createBlockRegistry({ maxRetainedChars: 10 });
    const a = registry.register({ kind: "tool", summary: "s1", fullText: "aaaaaaaa", lineCount: 1 });
    expect(registry.get(a)?.retained).toBe(true);

    const b = registry.register({ kind: "tool", summary: "s2", fullText: "bbbbbbbb", lineCount: 1 });

    expect(registry.get(a)?.retained).toBe(false);
    expect(registry.get(a)?.fullText).toBeUndefined();
    expect(registry.get(a)?.summary).toBe("s1");
    expect(registry.get(b)?.retained).toBe(true);
    expect(registry.get(b)?.fullText).toBe("bbbbbbbb");
  });

  test("maxRetainedChars: blocks that fit under the cap are all retained", () => {
    const registry = createBlockRegistry({ maxRetainedChars: 100 });
    const ids = [1, 2, 3].map((n) => registry.register({ kind: "tool", summary: `s${n}`, fullText: "xx", lineCount: 1 }));

    expect(ids.map((id) => registry.get(id)?.retained)).toEqual([true, true, true]);
  });

  test("AC8: expanding an evicted block yields the documented marker instead of its text", () => {
    const registry = createBlockRegistry({ maxBlocks: 1 });
    const a = registry.register(block(1));
    const b = registry.register(block(2));

    expect(EVICTED_BLOCK_TEXT).toContain("output no longer retained");
    expect(registry.bodyText(a)).toBe(EVICTED_BLOCK_TEXT);
    expect(registry.bodyText(b)).toBe("full text 2");
  });

  // Changed in T6/F5: an unknown id used to return EVICTED_BLOCK_TEXT, so a
  // caller could not tell "retention dropped it" from "never existed" and a
  // typo'd id copied the marker string under a "Copied to clipboard" toast.
  test("bodyText distinguishes an unknown id from an evicted block", () => {
    const registry = createBlockRegistry({ maxBlocks: 1 });
    const evicted = registry.register(block(1));
    registry.register(block(2));

    expect(registry.bodyText("no-such-block")).toBe(UNKNOWN_BLOCK_TEXT);
    expect(registry.bodyText(evicted)).toBe(EVICTED_BLOCK_TEXT);
    expect(UNKNOWN_BLOCK_TEXT).not.toBe(EVICTED_BLOCK_TEXT);
  });

  test("an evicted block can still be toggled and focused", () => {
    const registry = createBlockRegistry({ maxBlocks: 1 });
    const a = registry.register(block(1));
    registry.register(block(2));

    expect(registry.get(a)?.retained).toBe(false);
    registry.toggle(a);
    expect(registry.get(a)?.collapsed).toBe(false);
    expect(registry.focused()?.id).toBe(a);
  });
});

// --- the char cap is a real bound (AC8 / D-4 — T6/F2) ----------------------
//
// `enforceBounds` refuses to evict the newest retained block, so before this a
// SINGLE payload larger than `maxRetainedChars` escaped the cap entirely and was
// held for the process lifetime. The existing tests above only used 8-char
// payloads, so none of them ever crossed the cap in one register call.

describe("createBlockRegistry: oversized payloads (AC8)", () => {
  const oversized = "x".repeat(5_000);

  test("a single payload larger than the cap is clipped to the cap, not admitted whole", () => {
    const registry = createBlockRegistry({ maxRetainedChars: 100 });
    const id = registry.register({ kind: "output", summary: "big", fullText: oversized, lineCount: 1 });
    const state = registry.get(id);

    expect(state?.retained).toBe(true); // still expandable — its HEAD is kept
    expect(state?.truncated).toBe(true);
    expect(state?.fullText).toBe("x".repeat(100));
    expect(registry.retainedChars()).toBe(100);
    expect(registry.retainedChars()).toBeLessThanOrEqual(100);
  });

  test("the retained head is the START of the payload and the body flags the truncation", () => {
    const registry = createBlockRegistry({ maxRetainedChars: 20 });
    const id = registry.register({ kind: "output", summary: "big", fullText: `HEAD-${oversized}`, lineCount: 1 });

    expect(registry.bodyText(id).startsWith("HEAD-")).toBe(true);
    expect(registry.bodyText(id)).toContain(TRUNCATED_BLOCK_NOTICE);
    expect(registry.get(id)?.lineCount).toBe(1); // metadata describes the ORIGINAL
  });

  test("the cap still holds after a run of oversized payloads", () => {
    const registry = createBlockRegistry({ maxRetainedChars: 100 });
    for (let n = 0; n < 5; n++) {
      registry.register({ kind: "output", summary: `s${n}`, fullText: oversized, lineCount: 1 });
      expect(registry.retainedChars()).toBeLessThanOrEqual(100);
    }
    // Only the newest survives retained; the rest keep metadata + the marker.
    const list = registry.list();
    expect(list.map((b) => b.retained)).toEqual([false, false, false, false, true]);
    expect(registry.bodyText(list[0]?.id ?? "")).toBe(EVICTED_BLOCK_TEXT);
  });

  test("a payload that exactly fills the cap is retained whole and not marked truncated", () => {
    const registry = createBlockRegistry({ maxRetainedChars: 10 });
    const id = registry.register({ kind: "output", summary: "s", fullText: "0123456789", lineCount: 1 });

    expect(registry.get(id)?.truncated).toBe(false);
    expect(registry.bodyText(id)).toBe("0123456789");
    expect(registry.retainedChars()).toBe(10);
  });
});

// --- copy honesty (T6/F5) --------------------------------------------------
//
// `copy` used to hand `bodyText(id)` to the clipboard unconditionally and always
// toast "Copied to clipboard" — so copying an evicted block put the marker
// string on the clipboard and reported success. No `otui` is involved in the
// controller's copy path, so this runs without the optional dependency.

function navHarness(registry: BlockRegistry): {
  nav: ReturnType<typeof createBlockNavController>;
  copied: string[];
  toasts: string[];
} {
  const copied: string[] = [];
  const toasts: string[] = [];
  const nav = createBlockNavController({
    registry,
    view: () => undefined,
    scroll: { scrollTop: 0, stickyScroll: true },
    isBlocked: () => false,
    focusComposer: () => {},
    blurComposer: () => {},
    copyText: (text) => {
      copied.push(text);
    },
    toast: (message) => {
      toasts.push(message);
    },
    schedule: (run) => run(),
  });
  return { nav, copied, toasts };
}

describe("createBlockNavController: copy", () => {
  test("a retained block copies its payload and toasts success", () => {
    const registry = createBlockRegistry();
    const id = registry.register(block(1));
    const h = navHarness(registry);

    expect(h.nav.copy(id)).toBe(true);
    expect(h.copied).toEqual(["full text 1"]);
    expect(h.toasts).toEqual(["Copied to clipboard"]);
  });

  test("an evicted block copies NOTHING and says so instead of claiming success", () => {
    const registry = createBlockRegistry({ maxBlocks: 1 });
    const evicted = registry.register(block(1));
    registry.register(block(2));
    const h = navHarness(registry);

    expect(h.nav.copy(evicted)).toBe(false);
    expect(h.copied).toEqual([]);
    expect(h.toasts).toEqual(["Output no longer retained"]);
    expect(h.toasts).not.toContain("Copied to clipboard");
  });

  test("an unknown id copies nothing and toasts nothing", () => {
    const registry = createBlockRegistry();
    const h = navHarness(registry);

    expect(h.nav.copy("no-such-block")).toBe(false);
    expect(h.copied).toEqual([]);
    expect(h.toasts).toEqual([]);
  });

  test("a truncated block copies its head and says the copy is partial", () => {
    const registry = createBlockRegistry({ maxRetainedChars: 8 });
    const id = registry.register({ kind: "output", summary: "s", fullText: "x".repeat(100), lineCount: 1 });
    const h = navHarness(registry);

    expect(h.nav.copy(id)).toBe(true);
    expect(h.copied[0]).toBe(`${"x".repeat(8)}\n${TRUNCATED_BLOCK_NOTICE}`);
    expect(h.toasts).toEqual(["Copied to clipboard (truncated)"]);
  });

  test("a clipboard refusal is still reported as a failure with no toast", () => {
    const registry = createBlockRegistry();
    const id = registry.register(block(1));
    const toasts: string[] = [];
    const nav = createBlockNavController({
      registry,
      view: () => undefined,
      scroll: { scrollTop: 0, stickyScroll: true },
      isBlocked: () => false,
      focusComposer: () => {},
      blurComposer: () => {},
      copyText: () => {
        throw new Error("clipboard not permitted");
      },
      toast: (message) => {
        toasts.push(message);
      },
      schedule: (run) => run(),
    });

    expect(nav.copy(id)).toBe(false);
    expect(toasts).toEqual([]);
  });
});

describe("createBlockNavController: exit and scroll behavior (AC6)", () => {
  test("exiting block-nav does not force scrollTop back to savedScrollTop when user scrolled", () => {
    const registry = createBlockRegistry();
    registry.register(block(1));
    const scroll = { scrollTop: 10, stickyScroll: true, height: 20, scrollHeight: 100 };
    const nav = createBlockNavController({
      registry,
      view: () => undefined,
      scroll,
      isBlocked: () => false,
      focusComposer: () => {},
      blurComposer: () => {},
      copyText: () => {},
      toast: () => {},
      schedule: (run) => run(),
    });

    nav.enter();
    expect(nav.active()).toBe(true);
    expect(scroll.stickyScroll).toBe(false);

    // Simulate user scrolling to row 45 while in block navigation mode
    scroll.scrollTop = 45;

    nav.exit();
    expect(nav.active()).toBe(false);
    // User's scroll position must be preserved, not forced back to 10
    expect(scroll.scrollTop).toBe(45);
    // Not at bottom (45 < 100 - 20 - 3), so stickyScroll remains false
    expect(scroll.stickyScroll).toBe(false);
  });

  test("exiting block-nav restores stickyScroll when user scrolled near bottom", () => {
    const registry = createBlockRegistry();
    registry.register(block(1));
    const scroll = { scrollTop: 10, stickyScroll: true, height: 20, scrollHeight: 100 };
    const nav = createBlockNavController({
      registry,
      view: () => undefined,
      scroll,
      isBlocked: () => false,
      focusComposer: () => {},
      blurComposer: () => {},
      copyText: () => {},
      toast: () => {},
      schedule: (run) => run(),
    });

    nav.enter();
    // Scroll down to near bottom (scrollTop 78 >= 100 - 20 - 3 = 77)
    scroll.scrollTop = 78;

    nav.exit();
    expect(scroll.scrollTop).toBe(78);
    expect(scroll.stickyScroll).toBe(true);
  });
});

// --- streaming segmentation (risk R1 — T6/F4) ------------------------------

describe("createStreamSegmenter", () => {
  test("a fence split across chunk boundaries (mid-marker) still opens a code segment", () => {
    const s = createStreamSegmenter();
    s.push("intro\n`");
    s.push("``t");
    s.push("s\nconst x = 1;\n");
    const { segments } = s.state();

    expect(segments).toEqual([
      { kind: "text", text: "intro" },
      { kind: "code", lang: "ts", body: "const x = 1;" },
    ]);
  });

  test("token-by-token streaming ends at the same segments as segmentMarkdown", () => {
    const md = "before\n```ts\nconst x = 1;\n```\nafter\n";
    const s = createStreamSegmenter();
    for (const ch of md) {
      s.push(ch);
    }
    expect(s.state().segments).toEqual(segmentMarkdown(md.replace(/\n$/, "")));
  });

  test("R1: a token never re-segments the buffer — frozen segments keep their identity", () => {
    const s = createStreamSegmenter();
    s.push("a\n```ts\n1\n```\nb\n```py\n2\n```\n");
    const settled = s.state();
    expect(settled.frozen).toBe(4); // text, ```ts, text, ```py — all closed
    const before = settled.segments.slice(0, settled.frozen);

    for (const ch of "trailing prose keeps arriving\nand more\n") {
      s.push(ch);
      const now = s.state();
      expect(now.frozen).toBeGreaterThanOrEqual(settled.frozen); // monotonic
      for (const [i, segment] of before.entries()) {
        // Reference identity: a frozen segment is never rebuilt, so the caller
        // only ever repaints the single trailing segment.
        expect(now.segments[i]).toBe(segment);
      }
    }
  });

  test("frozen only advances when a closing fence lands, and never counts the trailing segment", () => {
    const s = createStreamSegmenter();
    expect(s.push("prose\n").frozen).toBe(0);
    expect(s.push("```ts\n").frozen).toBe(1); // the prose froze when the fence opened
    expect(s.push("const x = 1;\n").frozen).toBe(1);
    const closed = s.push("```\n");
    expect(closed.frozen).toBe(2);
    expect(closed.segments).toHaveLength(2); // no empty trailing text segment
  });

  test("reset() drops every frozen and pending segment", () => {
    const s = createStreamSegmenter();
    s.push("a\n```ts\n1\n```\ntail");
    expect(s.state().segments.length).toBeGreaterThan(0);

    s.reset();
    expect(s.state()).toEqual({ segments: [], frozen: 0 });

    // …and the next message starts clean, including the in-code flag.
    expect(s.push("plain").segments).toEqual([{ kind: "text", text: "plain" }]);
  });

  test("reset() clears an UNCLOSED fence so the next message is not swallowed as code", () => {
    const s = createStreamSegmenter();
    s.push("```ts\nconst x = 1;\n");
    expect(s.state().segments[0]?.kind).toBe("code");

    s.reset();
    expect(s.push("plain prose\n").segments).toEqual([{ kind: "text", text: "plain prose" }]);
  });

  test("DELIBERATE divergence: a trailing PARTIAL line is not fence-tested", () => {
    const s = createStreamSegmenter();
    // Mid-stream the fence marker is still part of an incomplete line, so it
    // shows as prose for exactly one token…
    expect(s.push("a\n```ts").segments).toEqual([{ kind: "text", text: "a\n```ts" }]);
    expect(segmentMarkdown("a\n```ts")).toEqual([
      { kind: "text", text: "a" },
      { kind: "code", lang: "ts", body: "" },
    ]);
    // …and is replaced by the code segment the moment the line completes.
    expect(s.push("\n").segments).toEqual([
      { kind: "text", text: "a" },
      { kind: "code", lang: "ts", body: "" },
    ]);
  });

  test("an unterminated fence keeps reporting the partial body as the trailing segment", () => {
    const s = createStreamSegmenter();
    s.push("```js\nconst partial = (");
    const { segments, frozen } = s.state();

    expect(frozen).toBe(0);
    expect(segments).toEqual([{ kind: "code", lang: "js", body: "const partial = (" }]);
  });

  test("CRLF chunks segment exactly like LF chunks", () => {
    const crlf = createStreamSegmenter();
    crlf.push("a\r\n```ts\r\nx\r\n```\r\nb\r\n");
    const lf = createStreamSegmenter();
    lf.push("a\n```ts\nx\n```\nb\n");

    expect(crlf.state()).toEqual(lf.state());
    expect(crlf.state().segments).toEqual([
      { kind: "text", text: "a" },
      { kind: "code", lang: "ts", body: "x" },
      { kind: "text", text: "b" },
    ]);
  });
});

describe("revealScrollTop", () => {
  test("does not move when the item already fits", () => {
    expect(revealScrollTop(10, 20, 12, 4)).toBe(10);
  });

  test("scrolls up when the item starts above the viewport", () => {
    expect(revealScrollTop(20, 10, 5, 3)).toBe(5);
  });

  test("scrolls down when the item ends below the viewport", () => {
    expect(revealScrollTop(0, 10, 8, 5)).toBe(3);
  });

  test("is a no-op when the viewport has no height", () => {
    expect(revealScrollTop(4, 0, 0, 3)).toBe(4);
  });
});

describe("clearTranscriptChildren", () => {
  test("removes every child of the parent box", () => {
    const kids = ["a", "b", "c"];
    const parent = {
      getChildren: () => [...kids],
      remove: (child: unknown) => {
        const i = kids.indexOf(child as string);
        if (i >= 0) {
          kids.splice(i, 1);
        }
      },
    };
    clearTranscriptChildren(parent);
    expect(kids).toEqual([]);
  });
});

// The clock is faked: it moves only when a test moves it or when text is painted,
// so these count repaints without depending on how fast the machine is.
describe("assistant stream repaint pacing", () => {
  const PAINT_MS = 2;
  let clock = 0;
  let painted: string[] = [];
  let nowSpy: ReturnType<typeof spyOn<Performance, "now">>;

  class PaintedText extends FakeStyledText {
    constructor(chunks: FakeChunk[]) {
      super(chunks);
      clock += PAINT_MS;
      painted.push(chunks.map((chunk) => chunk.text).join(""));
    }
  }

  class FakeBox {
    isDestroyed = false;
    maxWidth = 0;
    readonly children: unknown[] = [];
    add(child: unknown): void {
      this.children.push(child);
    }
    remove(child: unknown): void {
      this.children.splice(this.children.indexOf(child), 1);
    }
    destroyRecursively(): void {
      this.isDestroyed = true;
    }
  }

  const mount = () => {
    const parent = new FakeBox();
    const otui = { ...fakeOtui(), StyledText: PaintedText, BoxRenderable: FakeBox };
    const stream = createAssistantMessageStream(otui as never, {} as never, parent as never);
    return { parent, stream };
  };
  /** Longer than any rest these tests can schedule. */
  const rested = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 60));

  beforeEach(() => {
    clock = 1000;
    painted = [];
    nowSpy = spyOn(performance, "now").mockImplementation(() => clock);
  });
  afterEach(() => {
    nowSpy.mockRestore();
  });

  for (const [name, open, delta] of [
    ["code", "```ts\n", "a = b;\n"],
    ["prose without a blank line", "", "word **b** "],
  ] as const) {
    test(`a burst of ${name} deltas shares repaints, and the last delta is still painted`, async () => {
      const { stream } = mount();
      stream.push(`${open}first\n`);
      for (let i = 0; i < 2000; i++) {
        stream.push(delta);
      }
      stream.push("LAST");
      expect(painted.length).toBeLessThanOrEqual(2); // the first delta only (header + body)
      await rested();
      expect(painted.length).toBeLessThanOrEqual(4);
      expect(painted.at(-1)).toContain("LAST");
      stream.reset();
    });
  }

  test("deltas slower than the repaint are each painted at once", () => {
    const { stream } = mount();
    for (let i = 0; i < 20; i++) {
      stream.push(`w${i} `);
      expect(painted).toHaveLength(i + 1);
      expect(painted.at(-1)).toContain(`w${i} `);
      clock += PAINT_MS * 4;
    }
    stream.reset();
  });

  test("the last code segment includes deltas not painted yet, also after a cancel", () => {
    const { stream } = mount();
    stream.push("```ts\na\n");
    stream.push("b\n");
    expect(stream.lastCodeSegment()).toEqual({ lang: "ts", body: "a\nb" });
    stream.push("c\n");
    stream.reset();
    expect(stream.lastCodeSegment()).toEqual({ lang: "ts", body: "a\nb\nc" });
  });

  test("text read for a copy before its repaint is still painted", async () => {
    const { stream } = mount();
    stream.push("```ts\na\n");
    stream.push("b\n");
    stream.lastCodeSegment();
    await rested();
    expect(painted.at(-1)).toBe("a\nb");
    stream.reset();
  });

  test("finalize, reset and a destroyed container each cancel the waiting repaint", async () => {
    for (const end of ["finalize", "reset", "destroy"] as const) {
      const { parent, stream } = mount();
      stream.push("one ");
      stream.push("two");
      if (end === "finalize") {
        stream.finalize("one two three");
        expect(painted.at(-1)).toBe("one two three");
      } else if (end === "reset") {
        stream.reset();
      } else {
        (parent.children[0] as FakeBox).destroyRecursively();
      }
      const before = painted.length;
      await rested();
      expect(painted).toHaveLength(before);
    }
  });
});
