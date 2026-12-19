// The live model a `--record` run talks to, configured the way the assistant chat is: its saved `chat.provider` /
// `chat.model` selection, else keryx shell's saved one, with the credentials keryx already has (`keryx acp`'s own
// resolution). Only `--record` calls this; a plain scenario run never reaches a provider.

import { parseAcpArgs, readAssistantChatSelection, resolveAcpProvider } from "../../../src/commands/acp";
import type { ProviderPort } from "../../../src/harness/provider/types";

export async function liveProvider(scenario: string): Promise<ProviderPort> {
  const resolution = await resolveAcpProvider(parseAcpArgs([]), { assistantChat: readAssistantChatSelection(undefined, () => undefined) });
  if (resolution.kind !== "ready") {
    throw new Error(`scenario "${scenario}": cannot record, no live provider is configured. ${resolution.message}`);
  }
  return resolution.provider;
}
