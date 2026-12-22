// A value read from one file, read again only when the file changed.
//
// For a reader that is asked on a timer for a value that almost never changes
// and that another process may rewrite at any moment: asking costs one `stat`,
// and the file is read and parsed again only when its identity, size or
// modification time differs from the last read (or it appeared or went away).

import { statSync } from "node:fs";

function stampOf(file: string): string {
  try {
    const { mtimeMs, size, ino } = statSync(file);
    return `${file}\u0000${mtimeMs}:${size}:${ino}`;
  } catch {
    return `${file}\u0000absent`;
  }
}

/**
 * `read()` as of the current state of `file()`. `file` is asked each time, so a
 * caller whose file changes (another session) gets that file's value.
 */
export function cachedByFile<T>(file: () => string, read: () => T): () => T {
  let stamp: string | undefined;
  let value: T;
  return () => {
    const now = stampOf(file());
    if (now !== stamp) {
      // Read first: a failed read leaves the old stamp, so the next call reads again.
      value = read();
      stamp = now;
    }
    return value as T;
  };
}
