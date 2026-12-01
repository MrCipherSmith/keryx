import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Icon } from "../components/Icon";
import { Spinner } from "../components/ui";
import { basename, errMessage } from "../lib/format";
import { listSshFolders } from "../platform/commands";
import { absolutePath } from "./projectConfig";

type Listing = Awaited<ReturnType<typeof listSshFolders>>;

export function useSshFolders(host: string, listFolders = listSshFolders) {
  const [listing, setListing] = useState<Listing | null>(null);
  const [address, setAddress] = useState("");
  const [loading, setLoading] = useState(false);
  const [browseError, setBrowseError] = useState<{ message: string; path?: string } | null>(null);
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
    if (!host || (inFlight.current && inFlight.current.path === next)) return;
    const request = { path: next };
    inFlight.current = request;
    setLoading(true);
    setBrowseError(null);
    try {
      const result = await listFolders(host, next);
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
  }, [host, listFolders]);
  return { listing, address, setAddress, loading, browseError, setBrowseError, resetBrowse, browse, browsing: () => inFlight.current !== null };
}

export function SshFolderBrowser({ browser, busy = false, host }: { browser: ReturnType<typeof useSshFolders>; busy?: boolean; host: string }) {
  const { listing, address, setAddress, loading, browseError, setBrowseError, browse } = browser;
  const location = useRef<HTMLInputElement>(null);
  const addressHint = useId();
  const validAddress = absolutePath(address);
  const invalidAddress = address !== "" && !validAddress;
  useEffect(() => { if (listing) location.current?.focus(); }, [listing]);
  return <>
    {(listing || browseError || address) && <section className="ssh-folder-browser" aria-label="Remote project folder">
      <div className="ssh-folder-controls">
        <label>Remote folder<input ref={location} className="mono" disabled={busy} value={address} spellCheck={false} onChange={e => setAddress(e.target.value)}
          aria-invalid={invalidAddress || undefined} aria-describedby={invalidAddress ? addressHint : undefined}
          onKeyDown={e => { if (e.key === "Enter") { e.preventDefault(); if (validAddress) void browse(address); } }} /></label>
        <button type="button" className="btn" disabled={busy || loading || !validAddress || address === listing?.path} onClick={() => void browse(address)}>Go</button>
      </div>
      {invalidAddress && <small id={addressHint} className="field-hint">Enter an absolute remote folder path.</small>}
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
    {loading && <p className="ssh-folder-status" role="status"><Spinner /> {listing ? "Loading folders…" : `Connecting to ${host}…`}</p>}
    {browseError && <div className="inline-banner tone-warn" role="alert"><span>{browseError.message}</span>
      {listing && <><button type="button" className="btn btn-sm" disabled={busy} onClick={() => void browse(browseError.path)}>Retry folder</button>
        <button type="button" className="btn btn-sm" disabled={busy} onClick={() => { setBrowseError(null); setAddress(listing.path); }}>Stay here</button></>}
    </div>}
  </>;
}
