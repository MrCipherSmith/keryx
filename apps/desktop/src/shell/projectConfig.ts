export interface ProjectConfig {
  name: string;
  path: string;
  references: string[];
  host?: string;
}

const KEY = "keryx.desktop.projectConfigs";
const HIDDEN_RECENTS_KEY = "keryx.desktop.hiddenRecentProjects";
export const absolutePath = (path: unknown): path is string => typeof path === "string" && path.startsWith("/") && !/\p{Cc}/u.test(path);

export function validProject(value: unknown): value is ProjectConfig {
  if (!value || typeof value !== "object") return false;
  const { name, path, references, host } = value as Partial<ProjectConfig>;
  return typeof name === "string" && name.trim().length > 0 && !/\p{Cc}/u.test(name)
    && absolutePath(path) && Array.isArray(references) && references.length <= 16 && references.every(absolutePath)
    && (host === undefined || (typeof host === "string" && /^[A-Za-z0-9._][A-Za-z0-9._-]*$/.test(host)));
}

/** Native project views use this identity without treating the remote path as a local directory. */
export function projectTarget(project: Pick<ProjectConfig, "path" | "host">): string {
  return project.host === undefined ? project.path : `ssh:${project.host}:${project.path}`;
}

export function projectConfigs(): ProjectConfig[] {
  try { const items: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]"); return Array.isArray(items) ? items.filter(validProject) : []; }
  catch { return []; }
}

export function watchProjectConfigs(update: () => void): () => void {
  const onStorage = (event: StorageEvent) => { if (event.key === KEY || event.key === null) update(); };
  window.addEventListener("storage", onStorage);
  window.addEventListener(KEY, update);
  return () => { window.removeEventListener("storage", onStorage); window.removeEventListener(KEY, update); };
}

export function rememberProject(project: ProjectConfig) {
  localStorage.setItem(KEY, JSON.stringify([project, ...projectConfigs().filter(other => other.path !== project.path || other.host !== project.host)]));
  window.dispatchEvent(new Event(KEY));
}

// The welcome history blends saved configurations and the host's old path-only history.
// Dismissing an entry preserves the configuration (including remote references) for reuse.
export function hiddenRecentProjects(): Set<string> {
  try {
    const items: unknown = JSON.parse(localStorage.getItem(HIDDEN_RECENTS_KEY) ?? "[]");
    return new Set(Array.isArray(items) ? items.filter((item): item is string => typeof item === "string") : []);
  } catch {
    return new Set();
  }
}

export function hideRecentProjects(targets: readonly string[]): Set<string> {
  const hidden = hiddenRecentProjects();
  for (const target of targets) hidden.add(target);
  localStorage.setItem(HIDDEN_RECENTS_KEY, JSON.stringify([...hidden]));
  return hidden;
}

export function showRecentProject(target: string): void {
  try {
    const hidden = hiddenRecentProjects();
    if (hidden.delete(target)) localStorage.setItem(HIDDEN_RECENTS_KEY, JSON.stringify([...hidden]));
  } catch {
    /* Opening a project can still succeed without writable history preferences. */
  }
}

export function watchHiddenRecentProjects(update: (hidden: Set<string>) => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === HIDDEN_RECENTS_KEY || event.key === null) update(hiddenRecentProjects());
  };
  window.addEventListener("storage", onStorage);
  return () => window.removeEventListener("storage", onStorage);
}
