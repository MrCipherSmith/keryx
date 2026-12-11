import { Banner } from "../components/Status";
import { Button } from "../components/Button";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Icon } from "../components/Icon";
import { Spinner } from "../components/ui";
import { basename, errMessage } from "../lib/format";
import { isSshFolderError, listSshFolders, type FolderListing } from "../platform/commands";
import { absolutePath } from "./projectConfig";

type BrowseError = { message: string; path?: string; publicKeyDenied?: boolean };
type ListFolders = (path?: string) => Promise<FolderListing>;

export function useFolderListing(listFolders: ListFolders | null) {
  const [listing, setListing] = useState<FolderListing | null>(null);
  const [address, setAddress] = useState("");
  const [loading, setLoading] = useState(false);
  const [browseError, setBrowseError] = useState<BrowseError | null>(null);
  const inFlight = useRef<{ path?: string } | null>(null);
  useEffect(() => () => { inFlight.current = null; }, []);
  function resetBrowse() {
    inFlight.current = null;
    setLoading(false);
    setBrowseError(null);
    setListing(null);
    setAddress("");
  }

  const browse = useCallback(async (next?: string) => {
    if (!listFolders || (inFlight.current && inFlight.current.path === next)) return;
    const request = { path: next };
    inFlight.current = request;
    setLoading(true);
    setBrowseError(null);
    try {
      const result = await listFolders(next);
      if (inFlight.current !== request) return;
      setListing(result);
      setAddress(result.path);
    } catch (cause) {
      if (inFlight.current !== request) return;
      const error: BrowseError = isSshFolderError(cause)
        ? { message: cause.message, path: next, publicKeyDenied: cause.code === "publicKeyDenied" }
        : { message: errMessage(cause), path: next };
      setBrowseError(error);
      return error;
    } finally {
      if (inFlight.current === request) {
        inFlight.current = null;
        setLoading(false);
      }
    }
  }, [listFolders]);
  return { listing, address, setAddress, loading, browseError, setBrowseError, resetBrowse, browse, browsing: () => inFlight.current !== null };
}

export function useSshFolders(host: string, listFolders = listSshFolders) {
  const list = useCallback((path?: string) => listFolders(host, path), [host, listFolders]);
  return useFolderListing(host ? list : null);
}

export function FolderBrowser({ browser, busy = false, host }: { browser: ReturnType<typeof useFolderListing>; busy?: boolean; host?: string }) {
  const { listing, address, setAddress, loading, browseError, setBrowseError, browse } = browser;
  const remote = host !== undefined;
  const location = useRef<HTMLInputElement>(null);
  const addressHint = useId();
  const validAddress = absolutePath(address);
  const invalidAddress = address !== "" && !validAddress;
  useEffect(() => { if (listing || (!remote && browseError)) location.current?.focus(); }, [listing, remote, browseError]);
  return <>
    {(!remote || listing || browseError || address) && <section className="ssh-folder-browser" aria-label={remote ? "Remote project folder" : "Local folder browser"}>
      <div className="ssh-folder-controls">
        <label>{remote ? "Remote folder" : "Local folder"}<input ref={location} className="mono" disabled={busy} value={address} spellCheck={false} onChange={e => setAddress(e.target.value)}
          aria-invalid={invalidAddress || undefined} aria-describedby={invalidAddress ? addressHint : undefined}
          onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); if (validAddress) void browse(address); } }} /></label>
        <Button type="button" disabled={busy || loading || !validAddress || address === listing?.path} onClick={() => void browse(address)}>Go</Button>
      </div>
      {invalidAddress && <small id={addressHint} className="field-hint">{remote ? "Enter an absolute remote folder path." : "Enter an absolute folder path."}</small>}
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
    {loading && <p className="ssh-folder-status" role="status"><Spinner /> {listing || !remote ? "Loading folders…" : `Connecting to ${host}…`}</p>}
    {browseError && <Banner tone="warn" role="alert"><span>{browseError.message}</span>
      {(listing || !remote) && <Button type="button" size="sm" disabled={busy} onClick={() => void browse(browseError.path)}>Retry folder</Button>}
      {listing && <Button type="button" size="sm" disabled={busy} onClick={() => { setBrowseError(null); setAddress(listing.path); }}>Stay here</Button>}
    </Banner>}
  </>;
}
