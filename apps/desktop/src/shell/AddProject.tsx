import { useEffect, useRef, useState, type FormEvent } from "react";
import { Dialog } from "../components/ui";
import { basename, errMessage } from "../lib/format";
import { isTauri } from "../platform/backend";
import { listLocalFolders as loadLocalFolders, listSshFolders, pickFolder, unlockSshKey } from "../platform/commands";
import { absolutePath, validProject, type ProjectConfig } from "./projectConfig";
import { FolderBrowser, useFolderListing, useSshFolders } from "./FolderBrowser";
import "./AddProject.css";

type FolderChoice = "project" | "reference";

function LocalFolderPicker({ title, start, listFolders, chooseFolder, onDone }: {
  title: string; start?: string; listFolders: typeof loadLocalFolders; chooseFolder: typeof pickFolder;
  onDone: (folder: string | null) => void;
}) {
  const browser = useFolderListing(listFolders);
  const { address, browse, browseError, listing, loading } = browser;
  const [systemBusy, setSystemBusy] = useState(false);
  const [systemError, setSystemError] = useState<string | null>(null);
  useEffect(() => { void browse(start); }, [browse, start]);

  async function openSystemChooser() {
    setSystemBusy(true);
    setSystemError(null);
    try {
      const path = await chooseFolder(title);
      if (path) onDone(path);
    } catch (cause) { setSystemError(errMessage(cause)); }
    finally { setSystemBusy(false); }
  }

  return <Dialog title={title} icon="folderOpen" width={520} onClose={systemBusy ? null : () => onDone(null)} footer={<>
    <button type="button" className="btn" disabled={systemBusy} onClick={() => void openSystemChooser()}>Open system chooser…</button>
    <button type="button" className="btn" disabled={systemBusy} onClick={() => onDone(null)}>Cancel</button>
    <button type="button" className="btn btn-primary" disabled={systemBusy || loading || !listing || !!browseError || address !== listing.path}
      onClick={() => listing && !browser.browsing() && onDone(listing.path)}>Choose Folder</button>
  </>}>
    <FolderBrowser browser={browser} busy={systemBusy || loading} />
    {systemError && <p role="alert">{systemError}</p>}
  </Dialog>;
}

export function AddProject({ onClose, onOpen, allowSsh, listFolders = listSshFolders, unlockKey = unlockSshKey, chooseFolder = pickFolder,
  listLocalFolders = isTauri() ? loadLocalFolders : undefined }: {
  onClose: () => void; onOpen: (project: ProjectConfig) => Promise<void>; allowSsh: boolean;
  listFolders?: typeof listSshFolders; unlockKey?: typeof unlockSshKey; chooseFolder?: typeof pickFolder; listLocalFolders?: typeof loadLocalFolders;
}) {
  const [ssh, setSsh] = useState(false);
  const [name, setName] = useState("");
  const [host, setHost] = useState("");
  const [localPath, setLocalPath] = useState("");
  const [localRefs, setLocalRefs] = useState<string[]>([]);
  const [remoteRefs, setRemoteRefs] = useState<string[]>([]);
  const [reference, setReference] = useState("");
  const [working, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [folderChoice, setFolderChoice] = useState<FolderChoice | null>(null);
  const [focusFolder, setFocusFolder] = useState<FolderChoice | null>(null);
  const busy = working || folderChoice !== null;
  const localPathInput = useRef<HTMLInputElement>(null);
  const referenceButton = useRef<HTMLButtonElement>(null);
  const opening = useRef(false);
  const alias = host.trim();
  const canConnect = /^[A-Za-z0-9._][A-Za-z0-9._-]*$/.test(alias);
  const browser = useSshFolders(canConnect ? alias : "", listFolders);
  const { listing, loading, browseError, address, browse } = browser;
  const resetBrowse = () => { browser.resetBrowse(); setError(null); };
  const path = ssh ? listing?.path ?? "" : localPath;
  const invalidLocalPath = localPath !== "" && !absolutePath(localPath);
  const references = ssh ? remoteRefs : localRefs;
  const setRefs = ssh ? setRemoteRefs : setLocalRefs;
  const project = { path, references, name: name.trim() || basename(path) || path, ...(ssh && { host: alias }) };
  const ready = !busy && validProject(project) && (!ssh || (!reference && !loading && !browseError && address === path));

  useEffect(() => {
    if (!focusFolder) return;
    const target = focusFolder === "reference" && !referenceButton.current?.disabled ? referenceButton.current : localPathInput.current;
    target?.focus();
    setFocusFolder(null);
  }, [focusFolder]);

  function addReference(folder: string) {
    if (!absolutePath(folder)) return;
    setRefs(previous => [...new Set([...previous, folder])].slice(0, 16));
    setReference("");
  }

  async function pick(ref: boolean) {
    setError(null);
    if (listLocalFolders) {
      setFolderChoice(ref ? "reference" : "project");
      return;
    }
    setBusy(true);
    let folder: string | null = null;
    try {
      folder = ref
        ? await chooseFolder("Choose a reference folder")
        : await chooseFolder(
          "Choose the project folder",
          "Choose the project folder. If the picker is slow, click Cancel and paste the absolute path in Add Project.",
        );
      if (folder) ref ? addReference(folder) : setLocalPath(folder);
    } catch (cause) { setError(errMessage(cause)); }
    finally {
      setBusy(false);
      if (!ref && !folder) setFocusFolder("project");
    }
  }

  async function unlock() {
    if (busy || loading || !browseError?.publicKeyDenied) return;
    setBusy(true);
    try {
      await unlockKey(alias);
      const failure = await browse(browseError.path);
      if (failure?.publicKeyDenied) {
        browser.setBrowseError(current => current === failure ? {
          ...failure, message: "SSH accepted the key but could not reuse it. Check the SSH agent for this host, then retry.",
        } : current);
      }
    } catch (cause) {
      browser.setBrowseError(current => current === browseError ? { ...browseError, message: errMessage(cause) } : current);
    } finally { setBusy(false); }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready || browser.browsing() || opening.current) return;
    opening.current = true;
    setBusy(true);
    setError(null);
    try { await onOpen(project); }
    catch (cause) { setError(errMessage(cause)); setBusy(false); opening.current = false; }
  }

  return <><Dialog title="Add Project" width={520} onClose={busy ? null : onClose} footer={<>
    <button className="btn" disabled={busy} onClick={onClose}>Cancel</button>
    <button className="btn btn-primary" form="add-project-form" type="submit" disabled={!ready}>Open Project</button>
  </>}><form id="add-project-form" className="ssh-project-form" onSubmit={submit}>
    <label>Project name<input disabled={busy} value={name} onChange={e => setName(e.target.value)} placeholder="Defaults to the folder name" /></label>
    <label><span><input type="checkbox" disabled={busy || !allowSsh} checked={ssh}
      aria-describedby={allowSsh ? undefined : "ssh-desktop-hint"} onChange={e => {
      setSsh(e.target.checked);
      setReference("");
      resetBrowse();
    }} /> Connect via SSH</span></label>
    {!allowSsh && <small className="field-hint" id="ssh-desktop-hint">Open Keryx Desktop to connect over SSH.</small>}
    {ssh ? <>
      <div className="ssh-folder-controls">
        <label>SSH host alias<input disabled={busy} value={host} aria-invalid={Boolean(alias && !canConnect)}
          aria-describedby={alias && !canConnect ? "ssh-alias-error" : undefined} placeholder="devbox" spellCheck={false} autoCapitalize="none"
          onChange={e => { setHost(e.target.value); setRemoteRefs([]); setReference(""); resetBrowse(); }}
          onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); setError(null); void browse(); } }} /></label>
        {!listing && <button type="button" className="btn" disabled={busy || loading || !canConnect} onClick={() => { setError(null); void browse(); }}>
          {loading ? "Connecting…" : browseError ? "Retry connection" : "Connect"}
        </button>}
      </div>
      {alias && !canConnect && <small id="ssh-alias-error" className="field-hint">Enter a host name or an alias from your SSH config.</small>}
      <FolderBrowser browser={browser} busy={busy} host={alias} />
      {browseError?.publicKeyDenied &&
        <div>
          <small className="field-hint">Your SSH agent can keep the key unlocked for up to one hour.</small>
          <button type="button" className="btn" disabled={busy || loading} onClick={() => void unlock()}>
            {working ? "Unlocking SSH key…" : "Unlock SSH key…"}
          </button>
        </div>}
    </> : <>
      <div className="ssh-folder-controls">
        <label>Project folder<input ref={localPathInput} value={localPath} disabled={busy} placeholder="/path/to/project"
          spellCheck={false} autoCapitalize="none" aria-invalid={invalidLocalPath || undefined}
          aria-describedby={invalidLocalPath ? "local-project-folder-error" : "local-project-folder-hint"}
          onChange={e => { setLocalPath(e.target.value); setError(null); }} /></label>
        <button type="button" className="btn" disabled={busy} onClick={() => void pick(false)}>Choose project folder…</button>
      </div>
      {invalidLocalPath
        ? <small className="field-hint" id="local-project-folder-error">Enter an absolute folder path.</small>
        : <small className="field-hint" id="local-project-folder-hint">Paste an absolute path or choose a folder.</small>}
    </>}
    {(!ssh || listing) && <fieldset disabled={busy}><legend>Reference folders (read-only)</legend>
      {references.length > 0 && <ul>{references.map(folder => <li key={folder}>{folder} <button type="button" className="btn btn-sm" aria-label={`Remove ${folder}`} onClick={() => setRefs(items => items.filter(item => item !== folder))}>Remove</button></li>)}</ul>}
      {ssh && <label>Absolute remote reference path<input value={reference} onChange={e => setReference(e.target.value)} placeholder="/home/me/docs"
        onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); if (references.length < 16) addReference(reference); } }} /></label>}
      <button type="button" className="btn" ref={referenceButton} disabled={references.length >= 16 || (ssh && !absolutePath(reference))} onClick={() => ssh ? addReference(reference) : void pick(true)}>Add reference folder</button>
    </fieldset>}
    {error && <p role="alert">{error}</p>}
  </form></Dialog>
    {folderChoice && listLocalFolders && <LocalFolderPicker
      title={folderChoice === "reference" ? "Choose a reference folder" : "Choose the project folder"}
      start={folderChoice === "project" && absolutePath(localPath) ? localPath : undefined}
      listFolders={listLocalFolders} chooseFolder={chooseFolder} onDone={folder => {
        if (folder) folderChoice === "reference" ? addReference(folder) : setLocalPath(folder);
        setFocusFolder(folderChoice);
        setFolderChoice(null);
      }}
    />}
  </>;
}
