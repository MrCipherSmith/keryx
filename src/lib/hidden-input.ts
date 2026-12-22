// One raw-mode, no-echo line reader for the commands that ask for a secret on a
// terminal (`keryx providers add`'s API key, `keryx assistant telegram
// set-token`'s bot token). Terminal restoration and cancel handling are
// security-relevant, so there is one copy to fix (review finding ARC-R3-W5-F-001).

/** The slice of a TTY input the reader needs; `process.stdin` satisfies it. */
export interface HiddenInputStream {
  setRawMode(mode: boolean): unknown;
  resume(): unknown;
  pause(): unknown;
  on(event: "data", listener: (chunk: Buffer) => void): unknown;
  off(event: "data", listener: (chunk: Buffer) => void): unknown;
}

export interface HiddenLineOptions {
  /** Prompt text, written to `output` before reading. */
  readonly question: string;
  /** Default `process.stdin`. */
  readonly input?: HiddenInputStream;
  /** Where the prompt and the closing newline go. Default `process.stderr`. */
  readonly output?: { write(text: string): unknown };
}

/**
 * Read one line from a terminal without echoing it. Enter or Ctrl+D submits,
 * Backspace edits, Ctrl+C rejects with `Error("cancelled")`. The terminal is
 * always put back (raw mode off, listener removed, input paused) before the
 * promise settles. The rejection never carries what was typed.
 */
export function readHiddenLine(options: HiddenLineOptions): Promise<string> {
  const input = options.input ?? (process.stdin as unknown as HiddenInputStream);
  const output = options.output ?? process.stderr;
  output.write(options.question);
  return new Promise<string>((resolve, reject) => {
    let text = "";
    let done = false;
    const finish = (error?: Error): void => {
      if (done) return;
      done = true;
      input.setRawMode(false);
      input.off("data", onData);
      input.pause();
      output.write("\n");
      if (error === undefined) resolve(text);
      else reject(error);
    };
    // Terminal escape sequences (arrow keys, Home/End, Delete, SS3 keys) are not
    // part of the secret. The state survives across data chunks.
    let escape: "none" | "esc" | "csi" | "ss3" = "none";
    const onData = (chunk: Buffer): void => {
      for (const char of chunk.toString("utf8")) {
        if (escape === "esc") {
          if (char === "[") {
            escape = "csi";
            continue;
          }
          if (char === "O") {
            escape = "ss3";
            continue;
          }
          escape = "none";
          // A lone Esc must not swallow the key after it: Enter, Ctrl+C, Ctrl+D and
          // Backspace still act. Any other character is Alt+key (a terminal sends
          // Esc + key), and that pair is dropped.
          if (char !== "\r" && char !== "\n" && char !== "\u0003" && char !== "\u0004" && char !== "\u007f" && char !== "\b") continue;
        } else if (escape === "csi") {
          // Parameter and intermediate bytes continue; a final byte (0x40-0x7e) ends it.
          if (char >= "@" && char <= "~") escape = "none";
          continue;
        }
        if (escape === "ss3") {
          escape = "none";
          continue;
        }
        if (char === "\u001b") {
          escape = "esc";
          continue;
        }
        if (char === "\r" || char === "\n" || char === "\u0004") return finish();
        if (char === "\u0003") return finish(new Error("cancelled"));
        if (char === "\u007f" || char === "\b") text = Array.from(text).slice(0, -1).join("");
        else text += char;
      }
    };
    input.setRawMode(true);
    input.resume();
    input.on("data", onData);
  });
}
