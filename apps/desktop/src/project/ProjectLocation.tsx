import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Dialog } from "../components/ui";
import { basename } from "../lib/format";
import { pickFolder } from "../platform/commands";
import { absolutePath, projectConfigs, projectTarget, rememberProject } from "../shell/projectConfig";
import { SshFolderBrowser, useSshFolders } from "../shell/SshFolderBrowser";

interface ProjectLocation {
  host?: string;
  identity?: string;
  chooseFolder: typeof pickFolder;
  checkoutTarget: (path: string) => string;
}

const Location = createContext<ProjectLocation>({ chooseFolder: pickFolder, checkoutTarget: path => path });
export const useProjectLocation = () => useContext(Location);

interface Choice { title: string; resolve: (path: string | null) => void }

function FolderChoice({ host, cwd, choice, finish }: {
  host: string; cwd: string; choice: Choice; finish: (path: string | null) => void;
}) {
  const browser = useSshFolders(host);
  const { listing, loading, browseError, address, browse } = browser;
  useEffect(() => { void browse(cwd); }, [browse, cwd]);
  return <Dialog title={choice.title} width={520} onClose={() => finish(null)} footer={<>
    <button className="btn" onClick={() => finish(null)}>Cancel</button>
    <button className="btn btn-primary" disabled={!listing || loading || !!browseError || address !== listing.path}
      onClick={() => listing && !browser.browsing() && finish(listing.path)}>Choose folder</button>
  </>}>
    <p className="field-label">SSH · {host}</p>
    <SshFolderBrowser browser={browser} host={host} />
    {browseError && !listing && <button className="btn" onClick={() => void browse(cwd)}>Retry connection</button>}
  </Dialog>;
}

/** A checkout selected from this window belongs to the same machine as its workspace. */
export function ProjectLocationProvider({ host, cwd, identity, children }: {
  host?: string; cwd: string; identity: string; children: ReactNode;
}) {
  const [choice, setChoice] = useState<Choice | null>(null);
  const pending = useRef<Choice | null>(null);
  useEffect(() => () => { pending.current?.resolve(null); }, []);
  const finish = useCallback((path: string | null) => {
    pending.current?.resolve(path);
    pending.current = null;
    setChoice(null);
  }, []);
  const location = useMemo<ProjectLocation>(() => ({
    host, identity,
    chooseFolder: host ? (title = "Choose a folder") => new Promise(resolve => {
      pending.current?.resolve(null);
      const next = { title, resolve };
      pending.current = next;
      setChoice(next);
    }) : pickFolder,
    checkoutTarget(path) {
      if (!host) return path;
      if (!absolutePath(path)) throw new Error("Expected an absolute checkout path on the connected SSH host.");
      const project = { host, path, name: basename(path) || host, references: [] };
      const target = projectTarget(project);
      if (!projectConfigs().some(item => projectTarget(item) === target)) rememberProject(project);
      return target;
    },
  }), [host, identity]);
  return <Location.Provider value={location}>
    {children}
    {host && choice && <FolderChoice cwd={cwd} host={host} choice={choice} finish={finish} />}
  </Location.Provider>;
}
