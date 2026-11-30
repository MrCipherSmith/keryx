import { useEffect, useRef, useState, type FormEvent } from "react";
import { Icon } from "../components/Icon";
import { Dialog, Spinner } from "../components/ui";
import { basename, errMessage } from "../lib/format";
import { listSshFolders, pickFolder } from "../platform/commands";
import { absolutePath, validProject, type ProjectConfig } from "./projectConfig";
import "./AddProject.css";

type Listing = Awaited<ReturnType<typeof listSshFolders>>;

export function AddProject({ onClose, onOpen, allowSsh, listFolders = listSshFolders, chooseFolder = pickFolder }: {
  onClose: () => void; onOpen: (project: ProjectConfig) => Promise<void>; allowSsh: boolean;
  listFolders?: typeof listSshFolders; chooseFolder?: typeof pickFolder;
}) {
  const [ssh, setSsh] = useState(false);
  const [name, setName] = useState("");
  const [host, setHost] = useState("");
  const [localPath, setLocalPath] = useState("");
  const [localRefs, setLocalRefs] = useState<string[]>([]);
  const [remoteRefs, setRemoteRefs] = useState<string[]>([]);
  const [reference, setReference] = useState("");
  const [listing, setListing] = useState<Listing | null>(null);
  const [address, setAddress] = useState("");
  const [loading, setLoading] = useState(false);
  const [browseError, setBrowseError] = useState<{ message: string; path?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef<{ path?: string } | null>(null);
  const opening = useRef(false);
  const location = useRef<HTMLInputElement>(null);
  const alias = host.trim();
  const canConnect = /^[A-Za-z0-9._][A-Za-z0-9._-]*$/.test(alias);
  const path = ssh ? listing?.path ?? "" : localPath;
  const references = ssh ? remoteRefs : localRefs;
  const setRefs = ssh ? setRemoteRefs : setLocalRefs;
  const project = { path, references, name: name.trim() || basename(path) || path, ...(ssh && { host: alias }) };
  const ready = !busy && validProject(project) && (!ssh || (!reference && !loading && !browseError && address === path));

  useEffect(() => () => { inFlight.current = null; }, []);
  useEffect(() => { if (listing) location.current?.focus(); }, [listing]);

  function resetBrowse() {
    inFlight.current = null;
    setLoading(false);
    setBrowseError(null);
    setListing(null);
    setAddress("");
    setError(null);
  }

  async function browse(next?: string) {
    if (busy || !canConnect || (inFlight.current && inFlight.current.path === next)) return;
    const request = { path: next };
    inFlight.current = request;
    setLoading(true);
    setBrowseError(null);
    setError(null);
    try {
      const result = await listFolders(alias, next);
      if (inFlight.current !== request) return;
      setListing(result);
      setAddress(result.path);
    } catch (cause) {
      if (inFlight.current === request) setBrowseError({ message: errMessage(cause), path: next });
    } finally {
      if (inFlight.current === request) {
        inFlight.current = null;
        setLoading(false);
      }
    }
  }

  function addReference(folder: string) {
    if (!absolutePath(folder)) return;
    setRefs(previous => [...new Set([...previous, folder])].slice(0, 16));
    setReference("");
  }

  async function pick(ref: boolean) {
    setBusy(true);
    setError(null);
    try {
      const folder = await chooseFolder(ref ? "Choose a reference folder" : "Choose the project folder");
      if (folder) ref ? addReference(folder) : setLocalPath(folder);
    } catch (cause) { setError(errMessage(cause)); }
    finally { setBusy(false); }
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready || inFlight.current || opening.current) return;
    opening.current = true;
    setBusy(true);
    setError(null);
    try { await onOpen(project); }
    catch (cause) { setError(errMessage(cause)); setBusy(false); opening.current = false; }
  }

  return <Dialog title="Add Project" width={520} onClose={busy ? null : onClose} footer={<>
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
          onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); void browse(); } }} /></label>
        {!listing && <button type="button" className="btn" disabled={busy || loading || !canConnect} onClick={() => void browse()}>
          {loading ? "Connecting…" : browseError ? "Retry connection" : "Connect"}
        </button>}
      </div>
      {alias && !canConnect && <small id="ssh-alias-error" className="field-hint">Enter a host name or an alias from your SSH config.</small>}
      {(listing || browseError || address) && <section className="ssh-folder-browser" aria-label="Remote project folder">
        <div className="ssh-folder-controls">
          <label>Remote folder<input ref={location} className="mono" disabled={busy} value={address} spellCheck={false} onChange={e => setAddress(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); if (absolutePath(address)) void browse(address); } }} /></label>
          <button type="button" className="btn" disabled={busy || loading || !absolutePath(address) || address === listing?.path} onClick={() => void browse(address)}>Go</button>
        </div>
        {listing && <div className="ssh-folder-entries" aria-label={`Folders in ${listing.path}`} role="group">
          {listing.parent !== null && <button type="button" className="ssh-folder-entry" disabled={busy} onClick={() => void browse(listing.parent!)}>
            <Icon name="chevronUp" /> Parent folder
          </button>}
          {listing.folders.map(folder => {
            const child = absolutePath(folder) ? folder : listing.path.replace(/\/$/, "") + "/" + folder;
            return <button type="button" className="ssh-folder-entry" key={child} disabled={busy} onClick={() => void browse(child)}>
              <Icon name="folder" /><span>{basename(child)}</span><Icon name="chevronRight" size={14} />
            </button>;
          })}
          {!listing.folders.length && <p className="ssh-folder-empty">No subfolders.</p>}
        </div>}
      </section>}
      {loading && <p className="ssh-folder-status" role="status"><Spinner /> {listing ? "Loading folders…" : `Connecting to ${alias}…`}</p>}
      {browseError && <div className="inline-banner tone-warn" role="alert"><span>{browseError.message}</span>
        {listing && <><button type="button" className="btn btn-sm" disabled={busy} onClick={() => void browse(browseError.path)}>Retry folder</button>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => { setBrowseError(null); setAddress(listing.path); }}>Stay here</button></>}
      </div>}
    </> : <div><button type="button" className="btn" disabled={busy} onClick={() => void pick(false)}>Choose project folder…</button> {path}</div>}
    {(!ssh || listing) && <fieldset disabled={busy}><legend>Reference folders (read-only)</legend>
      {references.length > 0 && <ul>{references.map(folder => <li key={folder}>{folder} <button type="button" className="btn btn-sm" aria-label={`Remove ${folder}`} onClick={() => setRefs(items => items.filter(item => item !== folder))}>Remove</button></li>)}</ul>}
      {ssh && <label>Absolute remote reference path<input value={reference} onChange={e => setReference(e.target.value)} placeholder="/home/me/docs"
        onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); if (references.length < 16) addReference(reference); } }} /></label>}
      <button type="button" className="btn" disabled={references.length >= 16 || (ssh && !absolutePath(reference))} onClick={() => ssh ? addReference(reference) : void pick(true)}>Add reference folder</button>
    </fieldset>}
    {error && <p role="alert">{error}</p>}
  </form></Dialog>;
}
