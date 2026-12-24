/**
 * A run of `keryx skills overlay` that wrote nothing. `exitCode` 1: the run
 * was refused; 2: keryx could not tell (an unreadable record or source).
 */
export class OverlayError extends Error {
  override readonly name = "OverlayError";
  readonly exitCode: 1 | 2;

  constructor(message: string, exitCode: 1 | 2 = 1, options?: ErrorOptions) {
    super(message, options);
    this.exitCode = exitCode;
  }
}

/** The one user name that says nothing about the user: hosts give it to everybody. Any other may be a token. */
const PLAIN_USER = "git";

/** `text` with the user of every `scheme://user@…` and `user@host:…` address in it masked, unless it is `git`. */
export function maskUserInfo(text: string): string {
  return text
    .replace(/(:\/\/)([^/\s'"]*)@/g, (address, slashes: string, user: string) => (user === PLAIN_USER ? address : `${slashes}***@`))
    .replace(
      /(?<![^\s'"`(,])(git\+)?([^\s/\\'"`(),:]+)@(?=[^\s/\\@:]+:)/gi,
      (address, prefix: string | undefined, user: string) => (user === PLAIN_USER ? address : `${prefix ?? ""}***@`),
    );
}

/** `text` with anything shaped like a URL credential masked, for a message that may quote one. */
export function redactCredentials(text: string): string {
  return maskUserInfo(text)
    .replace(/[^\s/@:'"]+:[^\s/@'"]+@/g, "***@")
    .replace(/(:\/\/[^\s'"?#]*)[?#][^\s'"]*/g, "$1?***");
}
