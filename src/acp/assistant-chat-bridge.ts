// The chat process's side of the Telegram mirror (src/assistant/chat-mailbox.ts): what is said in the assistant
// chat goes to the outbox, and what arrives in the topic is handed to the app as a request, which the app answers
// after sending it like a typed message. Built by the server for the `assistant` profile only.

import { chatListening, listIncoming, queueAccepted, queueDrivenSession, queueMirror, queueVoice, removeChatListener, removeIncoming, type TurnReplyTarget, writeChatListener } from "../assistant/chat-mailbox";
import type { DrivenSession } from "../assistant/session-topics";
import { createTurnStatusRecorder, newTurnId, type TurnStatusRecorder } from "../assistant/turn-status";
import { fallbackRecap } from "../assistant/voice";
import { assistantRelayAvailable } from "../assistant/telegram-runtime";
import type { AcpClientRequestOutcome } from "./client-requests";
import { assistantOptedOut, DEFAULT_INCOMING_DELIVER_TIMEOUT_MS, type AcpAssistantOptions } from "./assistant-leg";

/** One turn of the chat, as the mirror sees it. */
export interface MirroredTurn {
  /** A piece of the reply. */
  text(chunk: string): void;
  /** The last `chars` of the reply came from a model call that failed and is made again: they are not part of it. */
  retract(chars: number): void;
  /** A tool call: what follows is a new paragraph. */
  boundary(): void;
  /** A tool call the status message shows (`$ gh pr list`, `Read a.ts`); a new paragraph too. */
  tool(name: string, input: unknown): void;
  /** A piece of the model's reasoning: its first line is shown in the status message. */
  thought(chunk: string): void;
  /** Output tokens of one model call. */
  usage(outputTokens: number): void;
  /**
   * A model call failed (keryx's `[error]` note, or the error the turn ended on). The turn then ends failed, and the
   * topic is told what failed instead of that the turn ended without a reply. The last one counts.
   */
  error(text: string): void;
  /** Something keryx tells the topics about this turn right away (a permission wait that timed out), not deduplicated. */
  note(text: string): void;
  /** Another message tells Telegram what this turn did (an errand's report): its reply stays in the chat unless it breaks. */
  reported(): void;
  /** The turn ended: `cancelled` (stopped), else `failed` when it ended with an error, else done. */
  finish(cancelled: boolean, failed?: boolean): void;
  /** The driven session the turn is about: its reply is copied into that session's topic. Absent: the machine topic only. */
  readonly session?: string;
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
   * A turn keryx started to relay a project session's reply or request (`assistant-project-replies.ts`): nobody's
   * message is mirrored, and the reply goes to the machine topic and to the topic of `session`, the project session.
   * `silent`: a done card (done-card.ts) already tells Telegram, so nothing of the turn is mirrored but its `note`s;
   * `"status"`: the reply is mirrored, with no live status before it (something else may yet stand in for the reply).
   */
  followUpStarted(session: string | undefined, silent?: boolean | "status"): MirroredTurn;
  /**
   * Whether the prompt `userText` is a message from the topic: `incomingId` is the inbox id a client that keeps it sends
   * back; without one the text is compared with those handed over and not used yet. Asked once per turn, when it starts.
   */
  startedByTopic(userText: string, incomingId?: string): boolean;
  /** The chat drives `session` now (it sent it a text): the assistant process gives it a topic. */
  drivenSession(session: DrivenSession): void;
  /**
   * Start taking messages from the topic. Only for a client that handles the request. A hand-off the app does not answer
   * within the deliver timeout is withdrawn (`attempt.signal` aborts); `attempt.late` hears the app's answer if it still
   * comes, so a message the app did take is not handed over again.
   */
  listen(deliver: (params: { id: string; text: string; at: string }, attempt: DeliveryAttempt) => Promise<AcpClientRequestOutcome>): void;
  /**
   * The app took the message `id` (it was 👍'd) but could not send it after all: the topic it came from is told to
   * send it again. Unknown or old ids are ignored.
   */
  undelivered(id: string): void;
  close(): void;
}

/** One hand-off of a topic message to the app: aborted when it waited too long; `late` takes an answer given after that. */
export interface DeliveryAttempt {
  readonly signal: AbortSignal;
  readonly late: (outcome: Exclude<AcpClientRequestOutcome, { kind: "closed" }>) => void;
}

/** A text handed to the app, and what the reply to it must do. */
interface Delivered {
  text: string;
  voice: boolean;
  /** The driven session whose topic the text was written in; absent: the machine topic (or an older project topic). */
  session: string | undefined;
  /** The topic's message: the turn's status, reply and voice note answer it. */
  reply: TurnReplyTarget | undefined;
}

/** Messages the app took, kept to tell their topic when the app could not send them after all. */
const ACCEPTED_KEEP = 32;
/** Messages handed to the app whose turn has not started: a queue in the app can be long, and a forgotten one would read as typed there. */
const AWAITING_TURN_KEEP = 256;
export const UNDELIVERED_NOTE = "Not delivered, send it again.";
export const EMPTY_TURN_NOTE = "The assistant ended the turn without a reply. See the chat in the app.";
/** What the topic is told when a model call failed; the error follows. */
export const MODEL_FAILED_NOTE = "The model call failed:";

/** The text of an `[error]` note without its mark, on one line. */
function errorText(text: string): string {
  return text.replace(/^\s*\[error\]\s*/i, "").replace(/\s+/g, " ").trim();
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
  /** As `quietly`, for a write whose result is needed: undefined when it failed. */
  const queueQuietly = <T,>(write: () => T): T | undefined => {
    try {
      return write();
    } catch {
      return undefined;
    }
  };
  /** Texts handed to the app: the turn each one starts is not echoed back into the topic. */
  const delivered: Delivered[] = [];
  /**
   * Texts handed to the app whose turn has not started, by inbox id, newest last. Unlike `delivered` a text stays here when
   * its hand-off timed out: the app may still have taken it, and its turn is then the topic's all the same.
   */
  const awaitingTurn = new Map<string, string>();
  /** Texts the app took, by inbox id, newest last. */
  const accepted = new Map<string, Delivered>();
  /**
   * The topics told in this burst that a turn ended empty or failed (`main`, or a session id). One notice per topic per
   * burst: follow-up turns keryx starts after a failure do not repeat it. A message from the operator in that topic, or
   * a reply posted there, starts a new burst.
   */
  const noticed = new Set<string>();
  const topicKey = (session: string | undefined): string => session ?? "main";
  const inFlight = new Set<string>();
  /** Inbox ids whose hand-off timed out, and when they may be handed over again. */
  const retryAfter = new Map<string, number>();
  const deliverTimeoutMs = options.incomingDeliverTimeoutMs ?? DEFAULT_INCOMING_DELIVER_TIMEOUT_MS;
  let timer: ReturnType<typeof setInterval> | undefined;

  /** Queue the spoken recap of `reply`; the model's retelling when the host has one, else the first sentences. */
  const speak = async (reply: string, topic: string | undefined, sessionId: string | undefined, target: TurnReplyTarget | undefined): Promise<void> => {
    let recap: string | undefined;
    try {
      recap = await hooks.recap?.(reply, sessionId);
    } catch {
      recap = undefined;
    }
    const spoken = recap !== undefined && recap.trim() !== "" ? recap : fallbackRecap(reply);
    quietly(() => queueVoice(dir, spoken, topic, undefined, { ...(target === undefined ? {} : { reply: target }), replyText: reply }));
  };

  /**
   * The mirror of one turn's reply. `session`: the driven session the turn is about; its reply is copied into that
   * session's topic. `fromSessionTopic`: the turn's message was written in that topic, so the turn's status, its quote
   * and its voice note go there. `noteEmpty`: an empty reply is said, since someone in the topic waits for it. `voice`:
   * the reply is spoken too. `target`: the message the turn answers. The turn's live status (turn-status.ts) is
   * recorded only while mirroring. `silent`: neither the status nor the reply goes to Telegram;
   * `"status"`: only the status does not.
   */
  const mirroredTurn = (
    session: string | undefined,
    fromSessionTopic: boolean,
    noteEmpty: boolean,
    voice: boolean,
    sessionId: string | undefined,
    target: TurnReplyTarget | undefined,
    silent: boolean | "status" = false,
  ): MirroredTurn => {
    let reply = "";
    let broken = false;
    let told = false;
    let failure: string | undefined;
    let status: TurnStatusRecorder | undefined;
    let turnId: string | undefined;
    const origin = fromSessionTopic ? session : undefined;
    if (silent === false && mirroring()) {
      quietly(() => {
        const id = newTurnId();
        status = createTurnStatusRecorder({ ...(dir === undefined ? {} : { dir }), turnId: id, ...(origin === undefined ? {} : { session: origin }), ...(target === undefined ? {} : { reply: target }) });
        turnId = id;
      });
    }
    /** A recorder that cannot write never stops a turn. */
    const record = (step: (recorder: TurnStatusRecorder) => void): void => {
      if (status !== undefined) quietly(() => step(status as TurnStatusRecorder));
    };
    /** Tell `session`'s topics something, once per burst. */
    const noticeOnce = (text: string): void => {
      const key = topicKey(session);
      if (noticed.has(key)) return;
      noticed.add(key);
      queueMirror(dir, "note", text, undefined, session);
    };
    return {
      ...(session !== undefined ? { session } : {}),
      text(chunk) {
        if (broken && reply !== "") reply += "\n\n";
        broken = false;
        reply += chunk;
        record((recorder) => recorder.text(chunk));
      },
      retract(chars) {
        reply = reply.slice(0, Math.max(0, reply.length - chars)).replace(/\n\n$/, "");
        broken = true;
      },
      boundary() {
        broken = true;
      },
      tool(name, input) {
        broken = true;
        record((recorder) => recorder.tool(name, input));
      },
      thought(chunk) {
        record((recorder) => recorder.thought(chunk));
      },
      usage(outputTokens) {
        record((recorder) => recorder.usage(outputTokens));
      },
      error(text) {
        const said = errorText(text);
        if (said !== "") failure = said;
      },
      note(text) {
        if (mirroring()) quietly(() => queueMirror(dir, "note", text, undefined, session));
      },
      reported() {
        told = true;
      },
      finish(cancelled, failed = false) {
        const broke = !cancelled && (failed || failure !== undefined);
        // The status ends first, so its message is final before the reply below it is posted.
        record((recorder) => recorder.finish(cancelled ? "stopped" : broke ? "failed" : "done"));
        if (silent === true || (told && !cancelled && !broke) || !mirroring()) return;
        const turn = { ...(target === undefined ? {} : { reply: target }), ...(turnId === undefined ? {} : { turnId }), ...(fromSessionTopic ? { fromSessionTopic: true } : {}) };
        quietly(() => {
          // The machine topic gets the reply, and the session's topic a copy, so both read the whole conversation.
          queueMirror(dir, "assistant", reply, undefined, session, turn);
          if (reply.trim() !== "") noticed.delete(topicKey(session));
          if (cancelled) queueMirror(dir, "note", "The reply was stopped in the app.", undefined, session);
          else if (failure !== undefined) noticeOnce(`${MODEL_FAILED_NOTE} ${failure}`);
          else if (reply.trim() === "" && (noteEmpty || failed)) noticeOnce(failed ? "The turn failed before the assistant replied. See the chat in the app." : EMPTY_TURN_NOTE);
        });
        // A voice note asked, so the answer is spoken as well: a recap, never the whole reply.
        if (!cancelled && voice && reply.trim() !== "") void speak(reply, origin, sessionId, target);
      },
    };
  };

  return {
    turnStarted(userText, sessionId) {
      const index = delivered.findIndex((entry) => entry.text === userText.trim());
      const fromTopic = index >= 0;
      const origin = fromTopic ? delivered[index] : undefined;
      if (fromTopic) delivered.splice(index, 1);
      // A typed message is answered as a reply to its "You · in the app" mirror.
      const typed = !fromTopic && mirroring() ? queueQuietly(() => queueMirror(dir, "you", userText)) : undefined;
      const target: TurnReplyTarget | undefined = origin?.reply ?? (typed === undefined ? undefined : { key: typed });
      // The operator wrote: a new burst in that topic, which may be told of an empty or failed turn again.
      noticed.delete(topicKey(origin?.session));
      return mirroredTurn(origin?.session, origin?.session !== undefined, fromTopic, origin?.voice === true, sessionId, target);
    },

    startedByTopic(userText, incomingId) {
      const text = userText.trim();
      const id = incomingId !== undefined && awaitingTurn.has(incomingId) ? incomingId : [...awaitingTurn].find(([, waiting]) => waiting === text)?.[0];
      if (id !== undefined) awaitingTurn.delete(id);
      return id !== undefined || incomingId !== undefined;
    },

    followUpStarted(session, silent: boolean | "status" = false) {
      // Nobody wrote the turn's message: only the assistant's relay of the project's reply is mirrored.
      return mirroredTurn(session, false, true, false, undefined, undefined, silent);
    },

    drivenSession(session) {
      if (mirroring()) quietly(() => queueDrivenSession(dir, session));
    },

    undelivered(id) {
      awaitingTurn.delete(id);
      const mark = accepted.get(id);
      if (mark === undefined) return;
      accepted.delete(id);
      // No turn will start for it: a later message with the same text must not take its place.
      const at = delivered.lastIndexOf(mark);
      if (at >= 0) delivered.splice(at, 1);
      if (!mirroring()) return;
      const turn = mark.reply === undefined ? {} : { reply: mark.reply, ...(mark.session === undefined ? {} : { fromSessionTopic: true }) };
      // An "assistant" line, so it quotes the message that was not delivered, in the topic it was written in.
      quietly(() => queueMirror(dir, "assistant", `⚠️ ${UNDELIVERED_NOTE}`, undefined, mark.session, turn));
    },

    listen(deliver) {
      if (timer !== undefined || assistantOptedOut(env)) return;
      quietly(() => writeChatListener(dir, pid));
      const poll = (): void => {
        quietly(() => {
          if (!chatListening(dir, (other) => other === pid)) writeChatListener(dir, pid);
          const waiting = listIncoming(dir, Date.now(), () => queueMirror(dir, "note", "A message waited too long for the chat and was not delivered. Send it again."));
          // One at a time, oldest first: the app answers as soon as it has taken or queued the text. A message whose
          // hand-off was just withdrawn waits out its back-off; the others go first meanwhile.
          const now = Date.now();
          for (const [id, at] of retryAfter) if (at <= now || !waiting.some((entry) => entry.id === id)) retryAfter.delete(id);
          const next = waiting.find((entry) => !retryAfter.has(entry.id));
          if (next === undefined || inFlight.size > 0) return;
          inFlight.add(next.id);
          const reply = next.chatId !== undefined && next.messageId !== undefined ? { chatId: next.chatId, messageId: next.messageId } : undefined;
          const mark: Delivered = { text: next.text.trim(), voice: next.voice === true, session: next.session, reply };
          delivered.push(mark);
          awaitingTurn.delete(next.id);
          awaitingTurn.set(next.id, mark.text);
          for (const oldest of awaitingTurn.keys()) {
            if (awaitingTurn.size <= AWAITING_TURN_KEEP) break;
            awaitingTurn.delete(oldest);
          }
          const forget = (): void => {
            const at = delivered.lastIndexOf(mark);
            if (at >= 0) delivered.splice(at, 1);
          };
          const refused = (): void => {
            forget();
            awaitingTurn.delete(next.id);
            removeIncoming(dir, next.id);
            quietly(() => queueMirror(dir, "note", "The app did not take that message. Send it again.", undefined, mark.session));
          };
          const tookIt = (outcome: AcpClientRequestOutcome): boolean =>
            outcome.kind === "result" && (outcome.result as { accepted?: unknown } | null)?.accepted === true;
          const acceptedNow = (): void => {
            removeIncoming(dir, next.id);
            accepted.set(next.id, mark);
            while (accepted.size > ACCEPTED_KEEP) {
              const oldest = accepted.keys().next().value;
              if (oldest === undefined) break;
              accepted.delete(oldest);
            }
            // The topic's message is in the chat now: 👍 on it, by the process that holds the bot.
            if (next.chatId !== undefined && next.messageId !== undefined) {
              const target = { chatId: next.chatId, messageId: next.messageId };
              quietly(() => queueAccepted(dir, target));
            }
          };
          // A hand-off the app does not answer in time is withdrawn: the inbox moves on, and the message stays in it for
          // a later try. It is not tried again before the app's late answer could have come, so a message the app did
          // take is not handed over twice.
          const abort = new AbortController();
          let expired = false;
          const lateAccepted = (outcome: AcpClientRequestOutcome): void => {
            if (!tookIt(outcome)) return;
            retryAfter.delete(next.id);
            quietly(acceptedNow);
          };
          const expiry = setTimeout(() => {
            expired = true;
            forget();
            retryAfter.set(next.id, Date.now() + deliverTimeoutMs);
            inFlight.delete(next.id);
            abort.abort();
          }, deliverTimeoutMs);
          expiry.unref?.();
          void deliver({ id: next.id, text: next.text, at: next.at }, { signal: abort.signal, late: lateAccepted })
            .then((outcome) => {
              if (expired) lateAccepted(outcome);
              else if (outcome.kind === "error") refused();
              else if (tookIt(outcome)) acceptedNow();
              // The app is not ready (still loading the chat), or the connection closed: it stays in the inbox.
              else {
                forget();
                awaitingTurn.delete(next.id);
              }
            })
            .catch(() => {
              if (!expired) refused();
            })
            .finally(() => {
              clearTimeout(expiry);
              if (!expired) inFlight.delete(next.id);
            });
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
