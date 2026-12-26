// Tree-sitter symbol/call extraction (specification.md §8.1, §9; T-B12).
//
// PURE structural walk over a parsed tree, producing a sorted, stable
// `SymbolLayer`. This module NEVER imports `web-tree-sitter` (C0-2/C0-14) — the
// adapter parses and passes the root node through the minimal `TsNode` shape
// below, so extraction is dependency-free and unit-testable with a plain mock
// tree. Determinism: symbols sorted by (path, startLine, name); calls sorted by
// (from, to, kind); ids are content-independent positional
// (`<path>#<Container>.<name>`, `@<startLine>` only on name collision).

import type { CallEdge, SymbolKind, SymbolLayer, SymbolNode } from "../types";

// The minimal syntax-node contract the walk needs. `web-tree-sitter`'s SyntaxNode
// is structurally compatible; a test can supply a hand-built mock.
export interface TsNode {
  type: string;
  text: string;
  startPosition: { row: number; column: number };
  endPosition: { row: number; column: number };
  childForFieldName(field: string): TsNode | null;
  readonly namedChildren: TsNode[];
  readonly children: TsNode[];
}

type Language = "typescript" | "javascript" | "java" | "python";

const FUNCTION_TYPES = new Set([
  // TypeScript/JavaScript
  "function_declaration", "function_signature", "generator_function_declaration",
  // Python
  "function_definition",
]);
const METHOD_TYPES = new Set([
  // TypeScript/JavaScript
  "method_definition", "method_signature",
  // Java
  "method_declaration",
]);
const CLASS_TYPES = new Set([
  // TypeScript/JavaScript
  "class_declaration", "class",
  // Java
  "class_declaration",
  // Python
  "class_definition",
]);
const INTERFACE_TYPES = new Set([
  // TypeScript/JavaScript
  "interface_declaration",
  // Java
  "interface_declaration",
]);
const CALL_TYPES = new Set([
  // TypeScript/JavaScript
  "call_expression", "new_expression",
  // Java
  "method_invocation",
  // Python
  "call",
]);
const ARROW_HOLDER_TYPES = new Set([
  // TypeScript/JavaScript
  "lexical_declaration", "variable_declaration",
]);

interface RawSymbol {
  base: string;
  node: SymbolNode;
}

// --- Built-in method surface -------------------------------------------------
//
// Both resolution passes below match a call to a project symbol BY NAME, using
// only the last dotted segment of the call expression. That threw the receiver
// away, so `SEMVER_RE.test(value)` — the RegExp method — was recorded as a call
// to whichever project symbol happens to be named `test`. Measured on this
// repository before the fix: 1,567 resolved call edges came from member
// expressions and 873 of them (56%) named a built-in method, including 272
// `.test` edges all pointing at `SearchController.test`
// (src/harness/search/controller.ts:40), 254 `console.log`/`Math.log` edges and
// 174 `Object.entries` edges. `keryx gdgraph symbol wikiAsk` listed
// `test (src/harness/search/controller.ts:40)` among its callees for exactly
// this reason: there is no such call.
//
// A member call is NOT noise in general — `service.wikiAsk(...)` is a real edge
// worth keeping — so the fix is not "drop member calls". What a structural walk
// cannot do is type the receiver: `x.get(k)` is `Map.prototype.get` or a project
// `get`, and nothing in the syntax says which. The rule below is therefore about
// OWNERSHIP of the name, not about the shape of the call:
//
//   * bare identifier call (`helper()`)          -> resolve by name (unchanged)
//   * `this` / `self` / `super` receiver         -> resolve by name; the
//                                                   receiver is the enclosing
//                                                   object, so the method is
//                                                   project-defined by
//                                                   construction
//   * any other receiver + a name owned by an
//     ECMAScript intrinsic or `console`          -> DO NOT resolve
//   * any other receiver + any other name        -> resolve by name (unchanged)
//
// A call we refuse to resolve is NOT dropped: it stays an `unresolved-call`
// edge carrying the full source expression (`SEMVER_RE.test`), which
// `querySymbol` renders through `SymbolRef.resolved:false` and
// `src/commands/gdgraph.ts` prints as `SEMVER_RE.test  (unresolved)`. Silently
// dropping it would make a real call vanish; resolving it makes a non-call look
// real. Marking it unresolved is the honest third option, and it reuses the
// marker the CLI already reads rather than adding a new one.
//
// The list is an EXPLICIT frozen set, not `Object.getOwnPropertyNames(...)` of
// the live intrinsics: the graph is a checked-in artifact and must not shift
// with the engine (Bun alone adds `console.screenshot`, `console.write`,
// `Math.sumPrecise`, `Map.prototype.getOrInsert`). Scope is the ECMAScript
// intrinsic surface plus `console`; host APIs (`stream.write`,
// `emitter.on`) are deliberately out — see the residuals in the flow report.
const BUILTIN_METHOD_NAMES: ReadonlySet<string> = new Set([
  // Object (statics + Object.prototype)
  "assign", "create", "defineProperties", "defineProperty", "entries", "freeze",
  "fromEntries", "getOwnPropertyDescriptor", "getOwnPropertyDescriptors",
  "getOwnPropertyNames", "getOwnPropertySymbols", "getPrototypeOf", "groupBy",
  "hasOwn", "hasOwnProperty", "is", "isExtensible", "isFrozen", "isPrototypeOf",
  "isSealed", "keys", "preventExtensions", "propertyIsEnumerable", "seal",
  "setPrototypeOf", "toLocaleString", "toString", "valueOf", "values",
  // Array (statics + Array.prototype)
  "at", "concat", "copyWithin", "every", "fill", "filter", "find", "findIndex",
  "findLast", "findLastIndex", "flat", "flatMap", "forEach", "from", "includes",
  "indexOf", "isArray", "join", "lastIndexOf", "map", "of", "pop", "push",
  "reduce", "reduceRight", "reverse", "shift", "slice", "some", "sort", "splice",
  "toReversed", "toSorted", "toSpliced", "unshift", "with",
  // String (statics + String.prototype)
  "charAt", "charCodeAt", "codePointAt", "endsWith", "fromCharCode",
  "fromCodePoint", "isWellFormed", "localeCompare", "match", "matchAll",
  "normalize", "padEnd", "padStart", "raw", "repeat", "replace", "replaceAll",
  "search", "split", "startsWith", "substr", "substring", "toLocaleLowerCase",
  "toLocaleUpperCase", "toLowerCase", "toUpperCase", "toWellFormed", "trim",
  "trimEnd", "trimStart",
  // Number / Math
  "abs", "acos", "acosh", "asin", "asinh", "atan", "atan2", "atanh", "cbrt",
  "ceil", "clz32", "cos", "cosh", "exp", "expm1", "floor", "fround", "hypot",
  "imul", "isFinite", "isInteger", "isNaN", "isSafeInteger", "log", "log10",
  "log1p", "log2", "max", "min", "parseFloat", "parseInt", "pow", "random",
  "round", "sign", "sin", "sinh", "sqrt", "tan", "tanh", "toExponential",
  "toFixed", "toPrecision", "trunc",
  // JSON
  "parse", "stringify",
  // Map / Set / WeakMap / WeakSet
  "add", "clear", "delete", "difference", "get", "has", "intersection",
  "isDisjointFrom", "isSubsetOf", "isSupersetOf", "set", "symmetricDifference",
  "union",
  // Promise
  "all", "allSettled", "any", "catch", "finally", "race", "reject", "resolve",
  "then", "withResolvers",
  // RegExp
  "compile", "exec", "test",
  // Date (statics + the get*/set*/to* surface)
  "getDate", "getDay", "getFullYear", "getHours", "getMilliseconds",
  "getMinutes", "getMonth", "getSeconds", "getTime", "getTimezoneOffset",
  "getUTCDate", "getUTCDay", "getUTCFullYear", "getUTCHours",
  "getUTCMilliseconds", "getUTCMinutes", "getUTCMonth", "getUTCSeconds", "now",
  "setDate", "setFullYear", "setHours", "setMilliseconds", "setMinutes",
  "setMonth", "setSeconds", "setTime", "setUTCDate", "setUTCFullYear",
  "setUTCHours", "setUTCMilliseconds", "setUTCMinutes", "setUTCMonth",
  "setUTCSeconds", "toDateString", "toISOString", "toJSON",
  "toLocaleDateString", "toLocaleTimeString", "toTimeString", "toUTCString",
  "UTC",
  // Function.prototype / Reflect
  "apply", "bind", "call", "construct", "deleteProperty", "ownKeys",
  // Symbol
  "for", "keyFor",
  // console
  "assert", "count", "countReset", "debug", "dir", "dirxml", "error", "group",
  "groupCollapsed", "groupEnd", "info", "table", "time", "timeEnd", "timeLog",
  "trace", "warn",
]);

// Receivers that are the enclosing object itself: a method reached through one
// of these is project-defined by construction, so the built-in guard above must
// never apply to it (`this.emit(...)` stays a resolved edge).
const SELF_RECEIVERS: ReadonlySet<string> = new Set(["this", "self", "super"]);

interface CalleeShape {
  /** Last dotted segment — the method/function name being invoked. */
  name: string;
  /** Everything before it, or `null` for a bare identifier call. */
  receiver: string | null;
}

// Split a raw callee expression (`SEMVER_RE.test`, `this.emit`, `helper`,
// `foo.bar(a, b)` from the Java/Python whole-node fallback) into receiver +
// name, using the same "cut at the first `(`" normalization `lastSegment` has
// always used.
function calleeShape(callee: string): CalleeShape {
  const withoutCall = callee.replace(/\(.*$/s, "").trim();
  const dot = withoutCall.lastIndexOf(".");
  if (dot < 0) {
    return { name: withoutCall, receiver: null };
  }
  // `a?.b` / `a!.b` — the optional/non-null marker belongs to the receiver.
  const receiver = withoutCall.slice(0, dot).trim().replace(/[?!]+$/, "");
  return { name: withoutCall.slice(dot + 1).trim(), receiver };
}

// Whether this call expression may be matched to a project symbol by name.
// See BUILTIN_METHOD_NAMES for the reasoning; `false` leaves the call as an
// `unresolved-call` edge that still carries the full source expression.
function isNameResolvableCallee(callee: string): boolean {
  const { name, receiver } = calleeShape(callee);
  if (!name) {
    return false;
  }
  if (receiver === null || SELF_RECEIVERS.has(receiver)) {
    return true;
  }
  return !BUILTIN_METHOD_NAMES.has(name);
}

// Extract the symbol layer from a parsed tree root. `filePath` is the owning
// file path (matches a file GraphNode.path).
export function extractSymbolLayer(root: TsNode, filePath: string, language: Language): SymbolLayer {
  const raw: RawSymbol[] = [];
  const calls: CallEdge[] = [];

  // Walk the tree, tracking the enclosing class/interface container + the
  // nearest enclosing symbol id (for call attribution).
  const visit = (node: TsNode, container: string | null, enclosingSymbolId: string | null): void => {
    let nextContainer = container;
    let nextEnclosing = enclosingSymbolId;

    const symbol = symbolFromNode(node, filePath, container, language);
    if (symbol) {
      raw.push(symbol);
      nextEnclosing = symbol.node.id;
      if (symbol.node.kind === "class" || symbol.node.kind === "interface") {
        nextContainer = symbol.node.name;
      }
    } else if (ARROW_HOLDER_TYPES.has(node.type)) {
      // `const foo = () => {}` / `const Bar = function () {}` — arrow/const fns.
      for (const declared of arrowFunctionSymbols(node, filePath, container, language)) {
        raw.push(declared);
        // Descend into the arrow body under this symbol's id below.
      }
    }

    if (CALL_TYPES.has(node.type)) {
      const call = callFromNode(node, filePath, enclosingSymbolId);
      if (call) {
        calls.push(call);
      }
    }

    for (const child of node.namedChildren) {
      visit(child, nextContainer, nextEnclosing);
    }
  };

  visit(root, null, null);

  // Disambiguate id collisions with a positional `@<startLine>` suffix.
  const baseCounts = new Map<string, number>();
  for (const entry of raw) {
    baseCounts.set(entry.base, (baseCounts.get(entry.base) ?? 0) + 1);
  }
  const symbolNodes: SymbolNode[] = raw.map((entry) => {
    if ((baseCounts.get(entry.base) ?? 0) > 1) {
      return { ...entry.node, id: `${entry.base}@${entry.node.startLine}` };
    }
    return entry.node;
  });

  // `defines` edges: file → each symbol (containment).
  const defines: CallEdge[] = symbolNodes.map((symbol) => ({
    id: `defines:${filePath}->${symbol.id}`,
    from: filePath,
    to: symbol.id,
    kind: "defines",
    resolved: true,
  }));

  // Resolve CALL targets to same-file symbols by name; else unresolved-call.
  // A call on a receiver we cannot type (`SEMVER_RE.test`) is never matched by
  // name when the name belongs to a built-in — see BUILTIN_METHOD_NAMES.
  const nameToId = new Map<string, string>();
  for (const symbol of symbolNodes) {
    if (!nameToId.has(symbol.name)) {
      nameToId.set(symbol.name, symbol.id);
    }
  }
  const resolvedCalls: CallEdge[] = calls.map((call, index) => {
    const calleeName = lastSegment(call.to);
    const target = isNameResolvableCallee(call.to) ? nameToId.get(calleeName) : undefined;
    if (target) {
      return {
        id: `call:${call.from}->${target}:${index}`,
        from: call.from,
        to: target,
        kind: "calls",
        resolved: true,
      };
    }
    return {
      id: `unresolved:${call.from}->${call.to}:${index}`,
      from: call.from,
      to: call.to,
      kind: "unresolved-call",
      resolved: false,
    };
  });

  const sortedSymbols = symbolNodes.slice().sort(compareSymbols);
  const sortedCalls = [...defines, ...resolvedCalls].sort(compareCalls);

  // Reassign call ids after sort so they are stable + positional-free of index
  // ordering surprises (ids derived from endpoints, not array position).
  const stableCalls = sortedCalls.map((call) => ({
    ...call,
    id: `${call.kind}:${call.from}=>${call.to}`,
  }));
  // De-duplicate identical edges (same from/to/kind) produced by repeats.
  const seen = new Set<string>();
  const dedupedCalls: CallEdge[] = [];
  for (const call of stableCalls) {
    const key = `${call.kind}|${call.from}|${call.to}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    dedupedCalls.push(call);
  }

  return { symbols: sortedSymbols, calls: dedupedCalls };
}

// Cross-file call resolution (global pass). `extractSymbolLayer` runs per file,
// so it can only resolve calls whose target is defined in the SAME file; every
// cross-file call is left as `unresolved-call` — which made callers/impact
// under-report badly (e.g. `TasksApi.runPipeline()` from another file). This
// pass runs AFTER all files are aggregated: it upgrades an `unresolved-call` to
// a resolved `calls` edge when the callee's last segment maps to EXACTLY ONE
// symbol across the whole graph. Ambiguous names (collisions) are left
// unresolved — never guess a wrong edge. Self-edges are dropped.
export function resolveCrossFileCalls(symbols: SymbolNode[], calls: CallEdge[]): CallEdge[] {
  const names = new SymbolNames();
  for (const symbol of symbols) names.add(symbol);
  return resolveCallsByName(names, calls);
}

/** Which symbol a name means across the whole graph: the one that carries it, or none when several do. */
export class SymbolNames {
  private readonly ids = new Map<string, string | null>();

  add(symbol: { name: string; id: string }): void {
    this.ids.set(symbol.name, this.ids.has(symbol.name) ? null : symbol.id);
  }

  uniqueId(name: string): string | null {
    return this.ids.get(name) ?? null;
  }
}

/** The global pass over any part of the graph's calls, as long as all calls with one `from` come together. */
export function resolveCallsByName(names: SymbolNames, calls: CallEdge[]): CallEdge[] {
  const seen = new Set<string>();
  const out: CallEdge[] = [];
  for (const call of calls) {
    let edge = call;
    // The same built-in guard the per-file pass applies: without it this pass
    // is strictly WORSE, because a unique project `test` anywhere in the graph
    // captures every `<regexp>.test(...)` in every file.
    if (call.kind === "unresolved-call" && isNameResolvableCallee(call.to)) {
      const target = names.uniqueId(lastSegment(call.to));
      if (target && target !== call.from) {
        edge = { id: `calls:${call.from}=>${target}`, from: call.from, to: target, kind: "calls", resolved: true };
      }
    }
    const key = `${edge.kind}|${edge.from}|${edge.to}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(edge);
  }
  return out;
}

function symbolFromNode(
  node: TsNode,
  filePath: string,
  container: string | null,
  language: Language,
): RawSymbol | null {
  const kind = symbolKind(node.type);
  if (!kind) {
    return null;
  }
  const name = nameOf(node);
  if (!name) {
    return null;
  }
  return makeSymbol(node, filePath, container, language, kind, name);
}

function arrowFunctionSymbols(
  node: TsNode,
  filePath: string,
  container: string | null,
  language: Language,
): RawSymbol[] {
  const out: RawSymbol[] = [];
  for (const declarator of node.namedChildren) {
    if (declarator.type !== "variable_declarator") {
      continue;
    }
    const value = declarator.childForFieldName("value");
    if (!value) {
      continue;
    }
    if (value.type === "arrow_function" || value.type === "function" || value.type === "function_expression") {
      const nameNode = declarator.childForFieldName("name");
      const name = nameNode?.text;
      if (name) {
        out.push(makeSymbol(declarator, filePath, container, language, "function", name));
      }
    }
  }
  return out;
}

function makeSymbol(
  node: TsNode,
  filePath: string,
  container: string | null,
  language: Language,
  kind: SymbolKind,
  name: string,
): RawSymbol {
  const startLine = node.startPosition.row + 1;
  const endLine = node.endPosition.row + 1;
  const base = container ? `${filePath}#${container}.${name}` : `${filePath}#${name}`;
  const symbol: SymbolNode = {
    id: base,
    kind,
    path: filePath,
    name,
    container,
    startLine,
    endLine,
    language,
    signature: renderSignature(node, kind, container, name),
  };
  return { base, node: symbol };
}

function callFromNode(node: TsNode, filePath: string, enclosingSymbolId: string | null): CallEdge | null {
  // Extract function/method reference from call expressions
  const fn = node.childForFieldName("function")
    ?? node.childForFieldName("constructor")
    ?? node.childForFieldName("method"); // Java method_invocation

  let calleeText: string;
  if (fn?.text) {
    calleeText = firstLine(fn.text);
  } else if (node.text) {
    // For Python and Java: fall back to extracting from full text
    calleeText = firstLine(node.text);
  } else {
    return null;
  }

  if (!calleeText) {
    return null;
  }
  return {
    id: "pending",
    from: enclosingSymbolId ?? filePath,
    to: calleeText,
    kind: "calls",
    resolved: false,
  };
}

function symbolKind(type: string): SymbolKind | null {
  if (FUNCTION_TYPES.has(type)) {
    return "function";
  }
  if (METHOD_TYPES.has(type)) {
    return "method";
  }
  if (CLASS_TYPES.has(type)) {
    return "class";
  }
  if (INTERFACE_TYPES.has(type)) {
    return "interface";
  }
  return null;
}

function nameOf(node: TsNode): string | null {
  const nameNode = node.childForFieldName("name");
  if (nameNode && nameNode.text) {
    return firstLine(nameNode.text);
  }
  return null;
}

function renderSignature(node: TsNode, kind: SymbolKind, container: string | null, name: string): string {
  const params = node.childForFieldName("parameters");
  const paramText = params ? firstLine(params.text) : "()";
  const prefix = container ? `${container}.` : "";

  switch (kind) {
    case "class":
      return `class ${name}`;
    case "interface":
      return `interface ${name}`;
    case "method":
      return `${prefix}${name}${paramText}`;
    case "function":
      return `${name}${paramText}`;
    default:
      return `${name}${paramText}`;
  }
}

function lastSegment(callee: string): string {
  return calleeShape(callee).name;
}

function firstLine(text: string): string {
  return text.split("\n")[0]?.trim() ?? "";
}

export function compareSymbols(a: SymbolNode, b: SymbolNode): number {
  if (a.path !== b.path) {
    return a.path < b.path ? -1 : 1;
  }
  if (a.startLine !== b.startLine) {
    return a.startLine - b.startLine;
  }
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

export function compareCalls(a: CallEdge, b: CallEdge): number {
  if (a.from !== b.from) {
    return a.from < b.from ? -1 : 1;
  }
  if (a.to !== b.to) {
    return a.to < b.to ? -1 : 1;
  }
  return a.kind < b.kind ? -1 : a.kind > b.kind ? 1 : 0;
}
