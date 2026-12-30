// "Continue in chat" for a task of another project: that project's view takes the text when it opens. Local storage is
// shared by every view of the app, and each text names its project.
const PREFIX = "keryx.desktop.scheduleChat:";
const LIFE_MS = 60_000;

/** Leaves `text` for the project's view. Returns a take-back for a switch that failed. */
export function leaveChatText(project: string, text: string): () => void {
  const key = PREFIX + project;
  const value = JSON.stringify({ text, expires: Date.now() + LIFE_MS });
  localStorage.setItem(key, value);
  return () => {
    if (localStorage.getItem(key) === value) localStorage.removeItem(key);
  };
}

/** Calls `take` with a text left for this project, now and when one arrives. */
export function watchChatText(project: string, take: (text: string) => void): () => void {
  const key = PREFIX + project;
  const consume = () => {
    const raw = localStorage.getItem(key);
    if (raw === null) return;
    localStorage.removeItem(key);
    try {
      const left = JSON.parse(raw) as { text?: unknown; expires?: unknown };
      if (typeof left.text === "string" && typeof left.expires === "number" && left.expires >= Date.now()) take(left.text);
    } catch {
      // Not one of ours.
    }
  };
  const onStorage = (event: StorageEvent) => { if (event.key === key && event.newValue) consume(); };
  window.addEventListener("storage", onStorage);
  consume();
  return () => window.removeEventListener("storage", onStorage);
}
