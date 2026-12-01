// Remember one unevaluated turn per project and session across a Desktop exit.
// The transcript stays in keryx. The mark carries only an attempt ID.
function key(project: string, sessionId: string) {
  return "keryx.pendingTurn.v1/" + encodeURIComponent(project) + "/" + encodeURIComponent(sessionId);
}

export function rememberPendingTurn(project: string, sessionId: string, attempt: string): void {
  try { localStorage.setItem(key(project, sessionId), attempt); } catch { /* storage can be unavailable */ }
}

export function finishPendingTurn(project: string, sessionId: string, attempt: string): void {
  try {
    const entry = key(project, sessionId);
    if (localStorage.getItem(entry) === attempt) localStorage.removeItem(entry);
  } catch { /* storage can be unavailable */ }
}

export function hasPendingTurn(project: string, sessionId: string): boolean {
  try { return localStorage.getItem(key(project, sessionId)) !== null; } catch { return false; }
}
