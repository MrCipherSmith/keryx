// The dev bridge's limits for Settings → Assistant, the mirror of src-tauri/src/assistant.rs (`MAX_RIGHTS`,
// `MAX_SETTINGS_OUTPUT`, `run_cli`). Apart from bridge.ts, which starts a server when imported, so they can be tested.

/** The largest rights document `rights set` takes, in UTF-8 bytes. */
export const MAX_RIGHTS_BYTES = 256 * 1024;

/**
 * The most of a settings verb's stdout or stderr kept, in UTF-8 bytes. Derived from `MAX_RIGHTS_BYTES` so every
 * document `rights set` takes can be read back: `rights show --json` prints it nested one level deeper and indented,
 * with the path and the floor classes, so its answer is larger than the document (review F-178).
 */
export const MAX_SETTINGS_OUTPUT_BYTES = 4 * MAX_RIGHTS_BYTES;

const utf8 = new TextEncoder();

export function rightsTooLarge(rights: string): boolean {
  return utf8.encode(rights).length > MAX_RIGHTS_BYTES;
}

/**
 * What the bridge hands back of a settings verb's output. A stdout past the limit is refused, as the host does: cut,
 * it is half a JSON view, and parsing it would fail with a misleading message. stderr is only shown, so it is capped.
 */
export function settingsOutput(verb: string, stdout: string, stderr: string): { stdout: string; stderr: string } {
  if (utf8.encode(stdout).length > MAX_SETTINGS_OUTPUT_BYTES) {
    throw new Error(`\`keryx ${verb}\` printed more than ${MAX_SETTINGS_OUTPUT_BYTES / 1024} KiB, so its answer was cut and is not used.`);
  }
  const errBytes = utf8.encode(stderr);
  return { stdout, stderr: errBytes.length > MAX_SETTINGS_OUTPUT_BYTES ? new TextDecoder().decode(errBytes.slice(0, MAX_SETTINGS_OUTPUT_BYTES)) : stderr };
}
