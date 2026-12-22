import { useLayoutEffect, useRef, useState } from "react";

type Entries<T> = Readonly<Record<string, T>>;

function restore<T>(prefix: string | undefined, decode: (value: unknown) => T | undefined): Entries<T> {
  if (!prefix) return {};
  const entries = new Map<string, T>();
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(prefix) || key === prefix) continue;
      try {
        const value = decode(JSON.parse(localStorage.getItem(key) ?? "null"));
        if (value !== undefined) entries.set(decodeURIComponent(key.slice(prefix.length)), value);
      } catch { /* a damaged record cannot hide another draft */ }
    }
  } catch { /* storage may be unavailable */ }
  return Object.fromEntries(entries);
}

const identity = <T,>(value: T): T => value;

/** The project view is keyed by identity. Only write entries edited by this view, so another window's draft stays intact. */
export function useDraftStorage<T>(
  project: string | undefined,
  section: "text" | "attachments",
  decode: (value: unknown) => T | undefined,
  encode: (value: T) => unknown = identity,
  same: (a: T | undefined, b: T | undefined) => boolean = Object.is,
) {
  const prefix = project === undefined ? undefined : `keryx.composer-draft.v1/${section}/${encodeURIComponent(project)}/`;
  const [entries, setEntries] = useState(() => restore(prefix, decode));
  const [saveFailed, setSaveFailed] = useState(false);
  const saved = useRef(entries);
  useLayoutEffect(() => {
    if (!prefix || saved.current === entries) return;
    try {
      for (const id of new Set([...Object.keys(saved.current), ...Object.keys(entries)])) {
        // A prefill before a session is created belongs to this window's next new session only.
        if (id === "") continue;
        const entry = entries[id];
        if (same(entry, saved.current[id])) continue;
        const value = entry === undefined ? undefined : encode(entry);
        const key = prefix + encodeURIComponent(id);
        if (value === undefined) localStorage.removeItem(key);
        else localStorage.setItem(key, JSON.stringify(value));
      }
      saved.current = entries;
      setSaveFailed(false);
    } catch { setSaveFailed(true); }
  }, [encode, entries, prefix, same]);
  return [entries, setEntries, saveFailed] as const;
}

export const decodeDraftText = (value: unknown): string | undefined => typeof value === "string" && value !== "" ? value : undefined;
