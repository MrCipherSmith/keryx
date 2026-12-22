import path from "node:path";

// How keryx re-invokes ITSELF — one rule, shared by every place that does it
// (`keryxSelfCommand` in `src/harness/tool/builtin/metaproject-tools.ts`, and
// `resolveKeryxInvocation` in `src/trigger/schedule.ts`, which the TUI's
// run-now and the printed cron/systemd lines both use).
//
// A `bun build --compile` binary reports its entry module from bun's embedded
// filesystem: `/$bunfs/root/<name>` on POSIX, `<drive>:\~BUN\root\<name>` on
// Windows. That path exists only inside the binary; the executable itself IS
// keryx. Handing it back as a script argument gives `keryx /$bunfs/root/keryx
// trigger run X` — every argument shifted by one (flow 300 review F2).

/** True when `entry` is a compiled binary's embedded entry module, not a real file. */
export function isCompiledBinaryEntry(entry: string): boolean {
  return entry.startsWith("/$bunfs/") || /^[A-Za-z]:[\\/]~BUN[\\/]/.test(entry);
}

/**
 * What precedes keryx's own words when this process starts itself with `process.execPath`: the runtime flags and the
 * entry script under `bun <entry>`, nothing in a compiled binary (the executable is keryx).
 */
export function selfEntryArgs(entry: string | undefined, runtimeFlags: readonly string[] = []): string[] {
  return entry === undefined || entry === "" || isCompiledBinaryEntry(entry) ? [] : [...runtimeFlags, entry];
}

/** Assets installed beside the native macOS Desktop sidecar, independent of the project being reviewed. */
export function desktopResourceDirectory(entry = process.argv[1] ?? "", executable = process.execPath): string | undefined {
  const bin = path.dirname(executable);
  return isCompiledBinaryEntry(entry) && path.basename(bin) === "MacOS"
    ? path.resolve(bin, "../Resources")
    : undefined;
}
