// ACP assigns new session IDs after MCP registration. Keep that registration's scope
// for the lifetime of this project view, including reconnects to the CLI.
const newSessionScopes = new Map<string, string>();
export const panelSessionScope = (sessionId: string | null) => sessionId === null ? null : newSessionScopes.get(sessionId) ?? sessionId;
export function bindPanelSessionScope(sessionId: string, scope: string): void {
  newSessionScopes.set(sessionId, scope);
}
