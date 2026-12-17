// The chat process's side of the Telegram mirror (src/assistant/chat-mailbox.ts): what is said in the assistant
// chat goes to the outbox, and what arrives in the topic is handed to the app as a request, which the app answers
// after sending it like a typed message. Built by the server for the `assistant` profile only.

import { chatListening, listIncoming, queueMirror, removeChatListener, removeIncoming, writeChatListener } from "../assistant/chat-mailbox";
import { assistantRelayAvailable } from "../assistant/telegram-runtime";
import type { AcpClientRequestOutcome } from "./client-requests";
import { assistantOptedOut, type AcpAssistantOptions } from "./assistant-leg";

/** One turn of the chat, as the mirror sees it. */
export interface MirroredTurn {
  /** A piece of the reply. */
  text(chunk: string): void;
  /** A tool call: what follows is a new paragraph. */
  boundary(): void;
  finish(cancelled: boolean): void;
}

export interface ChatBridge {
  turnStarted(userText: string): MirroredTurn;
  /** Start taking messages from the topic. Only for a client that handles the request. */
  listen(deliver: (params: { id: string; text: string; at: string }) => Promise<AcpClientRequestOutcome>): void;
  close(): void;
}

export function createChatBridge(options: AcpAssistantOptions = {}, pid: number = process.pid): ChatBridge {
  const env = options.env ?? process.env;
  const dir = options.dir;
  const available = options.relayAvailable ?? (() => assistantRelayAvailable(dir));
  const mirroring = (): boolean => {
    try {
      return !assistantOptedOut(env) && available();
    } catch {
      return false;
    }
  };
  /** A mirror that cannot be written never stops a turn. */
  const quietly = (write: () => void): void => {
    try {
      write();
    } catch {
      // The chat in the app is unaffected.
    }
  };
  /** Texts handed to the app: the turn each one starts is not echoed back into the topic. */
  const delivered: string[] = [];
  const inFlight = new Set<string>();
  let timer: ReturnType<typeof setInterval> | undefined;

  return {
    turnStarted(userText) {
      const index = delivered.indexOf(userText.trim());
      const fromTopic = index >= 0;
      if (fromTopic) delivered.splice(index, 1);
      else if (mirroring()) quietly(() => queueMirror(dir, "you", userText));
      let reply = "";
      let broken = false;
      return {
        text(chunk) {
          if (broken && reply !== "") reply += "\n\n";
          broken = false;
          reply += chunk;
        },
        boundary() {
          broken = true;
        },
        finish(cancelled) {
          if (!mirroring()) return;
          quietly(() => {
            queueMirror(dir, "assistant", reply);
            if (cancelled) queueMirror(dir, "note", "The reply was stopped in the app.");
            else if (reply.trim() === "" && fromTopic) queueMirror(dir, "note", "The assistant ended the turn without a reply. See the chat in the app.");
          });
        },
      };
    },

    listen(deliver) {
      if (timer !== undefined || assistantOptedOut(env)) return;
      quietly(() => writeChatListener(dir, pid));
      const poll = (): void => {
        quietly(() => {
          if (!chatListening(dir, (other) => other === pid)) writeChatListener(dir, pid);
          const waiting = listIncoming(dir, Date.now(), () => queueMirror(dir, "note", "A message waited too long for the chat and was not delivered. Send it again."));
          // One at a time, oldest first: the app answers as soon as it has taken or queued the text.
          const next = waiting[0];
          if (next === undefined || inFlight.size > 0) return;
          inFlight.add(next.id);
          delivered.push(next.text.trim());
          const forget = (): void => {
            const at = delivered.lastIndexOf(next.text.trim());
            if (at >= 0) delivered.splice(at, 1);
          };
          const refused = (): void => {
            forget();
            removeIncoming(dir, next.id);
            quietly(() => queueMirror(dir, "note", "The app did not take that message. Send it again."));
          };
          void deliver({ id: next.id, text: next.text, at: next.at })
            .then((outcome) => {
              if (outcome.kind === "error") refused();
              else if (outcome.kind === "result" && (outcome.result as { accepted?: unknown } | null)?.accepted === true) removeIncoming(dir, next.id);
              // The app is not ready (still loading the chat), or the connection closed: it stays in the inbox.
              else forget();
            })
            .catch(refused)
            .finally(() => inFlight.delete(next.id));
        });
      };
      timer = setInterval(poll, options.pollMs ?? 1000);
      timer.unref?.();
    },

    close() {
      if (timer === undefined) return;
      clearInterval(timer);
      timer = undefined;
      quietly(() => removeChatListener(dir, pid));
    },
  };
}
