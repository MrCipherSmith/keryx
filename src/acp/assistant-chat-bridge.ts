// The chat process's side of the Telegram mirror (src/assistant/chat-mailbox.ts): what is said in the assistant
// chat goes to the outbox, and what arrives in the topic is handed to the app as a request, which the app answers
// after sending it like a typed message. Built by the server for the `assistant` profile only.

import { chatListening, listIncoming, queueAccepted, queueMirror, queueVoice, removeChatListener, removeIncoming, writeChatListener } from "../assistant/chat-mailbox";
import { fallbackRecap } from "../assistant/voice";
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
  /** The project topic the turn's message came from (its reply goes there); absent: the assistant's own topic. */
  readonly topic?: string;
}

export interface ChatBridgeHooks {
  /**
   * A short spoken recap of a finished reply, or `undefined` when there is none (the bridge then builds a plain one
   * from the first sentences). `sessionId` is the chat session whose model may retell it.
   */
  recap?: (reply: string, sessionId: string | undefined) => Promise<string | undefined>;
}

export interface ChatBridge {
  turnStarted(userText: string, sessionId?: string): MirroredTurn;
  /**
   * A turn keryx started to relay a project session's reply (`assistant-project-replies.ts`): nobody's message is
   * mirrored, and the reply goes to `topic`, the topic of the turn that sent to the project.
   */
  followUpStarted(topic: string | undefined): MirroredTurn;
  /** Start taking messages from the topic. Only for a client that handles the request. */
  listen(deliver: (params: { id: string; text: string; at: string }) => Promise<AcpClientRequestOutcome>): void;
  close(): void;
}

/** A text handed to the app, and what the reply to it must do. */
interface Delivered {
  text: string;
  voice: boolean;
  project: string | undefined;
}

export function createChatBridge(options: AcpAssistantOptions = {}, pid: number = process.pid, hooks: ChatBridgeHooks = {}): ChatBridge {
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
  const delivered: Delivered[] = [];
  const inFlight = new Set<string>();
  let timer: ReturnType<typeof setInterval> | undefined;

  /** Queue the spoken recap of `reply`; the model's retelling when the host has one, else the first sentences. */
  const speak = async (reply: string, project: string | undefined, sessionId: string | undefined): Promise<void> => {
    let recap: string | undefined;
    try {
      recap = await hooks.recap?.(reply, sessionId);
    } catch {
      recap = undefined;
    }
    const spoken = recap !== undefined && recap.trim() !== "" ? recap : fallbackRecap(reply);
    quietly(() => queueVoice(dir, spoken, project));
  };

  /**
   * The mirror of one turn's reply. `project`: the topic it goes to. `noteEmpty`: an empty reply is said, since someone
   * in the topic waits for it. `voice`: the reply is spoken too.
   */
  const mirroredTurn = (project: string | undefined, noteEmpty: boolean, voice: boolean, sessionId: string | undefined): MirroredTurn => {
    let reply = "";
    let broken = false;
    return {
      ...(project !== undefined ? { topic: project } : {}),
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
          // A message from a project topic is answered in that topic, so text and voice stay together.
          queueMirror(dir, "assistant", reply, undefined, project);
          if (cancelled) queueMirror(dir, "note", "The reply was stopped in the app.", undefined, project);
          else if (reply.trim() === "" && noteEmpty) queueMirror(dir, "note", "The assistant ended the turn without a reply. See the chat in the app.", undefined, project);
        });
        // A voice note asked, so the answer is spoken as well: a recap, never the whole reply.
        if (!cancelled && voice && reply.trim() !== "") void speak(reply, project, sessionId);
      },
    };
  };

  return {
    turnStarted(userText, sessionId) {
      const index = delivered.findIndex((entry) => entry.text === userText.trim());
      const fromTopic = index >= 0;
      const origin = fromTopic ? delivered[index] : undefined;
      if (fromTopic) delivered.splice(index, 1);
      else if (mirroring()) quietly(() => queueMirror(dir, "you", userText));
      return mirroredTurn(origin?.project, fromTopic, origin?.voice === true, sessionId);
    },

    followUpStarted(topic) {
      // Nobody wrote the turn's message: only the assistant's relay of the project's reply is mirrored.
      return mirroredTurn(topic, true, false, undefined);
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
          const mark: Delivered = { text: next.text.trim(), voice: next.voice === true, project: next.project };
          delivered.push(mark);
          const forget = (): void => {
            const at = delivered.lastIndexOf(mark);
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
              else if (outcome.kind === "result" && (outcome.result as { accepted?: unknown } | null)?.accepted === true) {
                removeIncoming(dir, next.id);
                // The topic's message is in the chat now: 👍 on it, by the process that holds the bot.
                if (next.chatId !== undefined && next.messageId !== undefined) {
                  const target = { chatId: next.chatId, messageId: next.messageId };
                  quietly(() => queueAccepted(dir, target));
                }
              }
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
