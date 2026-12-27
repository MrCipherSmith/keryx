// Output channel owner (spec.md §2.5, T8). Writes a mandatory structured
// audit-log line for every mutating action (`audit`), reusing `formatAuditLine`
// from `audit-log.ts`. Outcome classification lives in the pure sibling
// `output-channel-logic.ts`; this file is the thin `vscode`-calling shell.

import * as vscode from "vscode";
import { formatAuditLine, type AuditActor, type AuditEvent } from "./audit-log";
import { buildAuditEvent } from "./output-channel-logic";

export class KeryxOutputChannel implements vscode.Disposable {
  private readonly channel: vscode.OutputChannel;

  constructor(channel: vscode.OutputChannel) {
    this.channel = channel;
  }

  dispose(): void {
    this.channel.dispose();
  }

  /**
   * AC6: write exactly one audit-log line for one mutating action. Callers
   * (e.g. `extension.ts`'s `keryx.init` command handler) must call this
   * exactly once per action — including on a failure path, which is still an
   * outcome worth one line, never zero and never a silent skip.
   */
  audit(actor: AuditActor, action: string, exitCode: number, detail?: string): void {
    const event: AuditEvent = {
      ...buildAuditEvent(actor, action, exitCode, detail),
      timestamp: new Date().toISOString(),
    };
    this.channel.appendLine(formatAuditLine(event));
  }

  /** Write a raw line (diagnostics, non-audit informational output). */
  appendLine(line: string): void {
    this.channel.appendLine(line);
  }

}

/** Construct the extension's single output channel wrapper. Call once from `activate()`. */
export function createKeryxOutputChannel(): KeryxOutputChannel {
  return new KeryxOutputChannel(vscode.window.createOutputChannel("Keryx"));
}
