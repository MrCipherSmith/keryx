import type { AffectedRef, AffectedResult, AffectedSymbol } from "./affected";

export interface AffectedPanelProps {
  /** `null` while nothing is loaded. */
  result: AffectedResult | null;
  loading?: boolean;
  error?: string | null;
  /** Opens a file (later wired to the Files tab). */
  onOpenFile: (path: string) => void;
  /** Rebuilds the code graph. Never called by the panel on its own. */
  onRebuildGraph: () => void;
  /** Loads the callers of a symbol whose callers were deferred. */
  onLoadCallers?: (symbolId: string) => void;
  /** Loads importers of importers. */
  onLoadMoreImporters?: () => void;
}

function RefButton({ item, onOpenFile }: { item: AffectedRef; onOpenFile: (path: string) => void }) {
  return <button type="button" className="affected-ref" onClick={() => onOpenFile(item.path)}
    title={item.path}>{item.path}{item.line !== undefined ? `:${item.line}` : ""}</button>;
}

function SymbolRow({ symbol, onOpenFile, onLoadCallers }: {
  symbol: AffectedSymbol; onOpenFile: (path: string) => void; onLoadCallers?: (symbolId: string) => void;
}) {
  return <li className="affected-symbol" data-changed={symbol.changed ? "true" : "false"}>
    <div className="affected-symbol-head">
      <button type="button" className="affected-ref" onClick={() => onOpenFile(symbol.path)}
        title={symbol.path}>{symbol.title}{symbol.line !== undefined ? `:${symbol.line}` : ""}</button>
      {symbol.changed && <span className="affected-changed-mark">changed</span>}
    </div>
    {symbol.callers === null
      ? <div className="affected-callers-deferred">
        {symbol.callersFailed ? "Callers could not be loaded. " : "Callers not loaded. "}
        {onLoadCallers && <button type="button" className="affected-link" onClick={() => onLoadCallers(symbol.id)}>Load callers</button>}
      </div>
      : symbol.callers.length === 0
        ? <div className="affected-callers-empty">No callers</div>
        : <ul className="affected-callers">
          {symbol.callers.map((caller) => <li key={caller.id}><RefButton item={caller} onOpenFile={onOpenFile} /></li>)}
        </ul>}
  </li>;
}

/** The "Затронуто" block: a freshness warning, importers, and symbols with their callers. */
export function AffectedPanel({ result, loading, error, onOpenFile, onRebuildGraph, onLoadCallers, onLoadMoreImporters }: AffectedPanelProps) {
  return <section className="affected-panel" aria-label="Affected">
    <div className="affected-head">
      <h3>Affected</h3>
      <button type="button" className="affected-rebuild" onClick={onRebuildGraph}>Rebuild graph</button>
    </div>
    {loading && <p className="affected-loading" role="status">Loading</p>}
    {error && <p className="affected-error" role="alert">{error}</p>}
    {result && <>
      {result.warning && <p className="affected-warning" role="alert" data-graph={result.graph}>{result.warning}</p>}
      {result.partial && <p className="affected-partial">The list may be incomplete.</p>}
      <h4>Imported by ({result.importers.length})</h4>
      {result.importers.length === 0
        ? <p className="affected-empty">No importers found</p>
        : <ul className="affected-importers">
          {result.importers.map((importer) => <li key={importer.id}><RefButton item={importer} onOpenFile={onOpenFile} /></li>)}
        </ul>}
      {onLoadMoreImporters && result.importersDepth === 1 && result.graph !== "missing" &&
        <button type="button" className="affected-link" onClick={onLoadMoreImporters}>Show importers of importers</button>}
      {result.hasSymbolLayer
        ? <>
          <h4>Symbols ({result.symbols.length})</h4>
          {result.symbols.length === 0
            ? <p className="affected-empty">No symbols found</p>
            : <ul className="affected-symbols">
              {result.symbols.map((symbol) => <SymbolRow key={symbol.id} symbol={symbol} onOpenFile={onOpenFile} onLoadCallers={onLoadCallers} />)}
            </ul>}
        </>
        : <p className="affected-no-symbols">Symbols are not indexed; only importers are shown.</p>}
    </>}
  </section>;
}
