import { useCallback, useState, type Dispatch, type SetStateAction } from "react";

function isUpdater<T>(action: SetStateAction<T>): action is (previous: T) => T {
  return typeof action === "function";
}

/**
 * State that belongs to one key, as if its owner remounted on the key. Read under a new key it is the initial value
 * from that very render (so no render shows the previous key's value), and a setter made under one key never writes
 * another key's value: a late answer for an earlier account or repository changes nothing.
 */
export function useKeyedState<T>(key: string, initial: () => T): [T, Dispatch<SetStateAction<T>>] {
  const [held, setHeld] = useState(() => ({ key, value: initial() }));
  let current = held;
  if (held.key !== key) {
    // A render-phase update of this component's own state: React renders again before committing.
    current = { key, value: initial() };
    setHeld(current);
  }
  const set = useCallback((action: SetStateAction<T>) => setHeld(old => {
    if (old.key !== key) return old;
    const value = isUpdater(action) ? action(old.value) : action;
    return Object.is(value, old.value) ? old : { key, value };
  }), [key]);
  return [current.value, set];
}
