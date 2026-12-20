// The assistant service's chat host (assistant v2 P3 slice 1; docs/decisions/assistant-v2/ADR-0002-assistant-service.md).
//
// With `KERYX_ASSISTANT_SERVICE=1` the assistant process (`runAssistant`) owns the assistant chat instead of Keryx
// Desktop. It runs the unchanged ACP server, `keryx acp --profile assistant`, as a SUPERVISED CHILD and is that
// child's only client:
//
//   Telegram ─► assistant process ─► chat-inbox ─► child ─► `_keryx/assistant/incoming` ─► this host (accepts, queues)
//   queue (service-chat.json) ─► `session/prompt` (marked unwatched) ─► child ─► reply mirrored to Telegram
//   a question or approval of the chat ─► left open here ─► the child's relay leg posts it to Telegram; a press
//                                         answers it, or the permission/question wait runs out and declines it
//
// The child crashing does not stop the Telegram loop: the supervisor starts it again after a backoff, the session is
// loaded again (history and model come back with it), and the queue goes on. A turn that was running when its child
// ended is not run again; the owner is told in Telegram (ADR-0002, provisional decision 1).
//
// Desktop attaching to the service is slice 2: here nobody else talks to the child.

import { readConfigFile, writeOwnerOnlyFileAtomic } from "../lib/config-dir";
import { chatListening, queueMirror } from "../assistant/chat-mailbox";
import { processIsAlive } from "../assistant/telegram-runtime";
import { removeServiceState, SERVICE_PARENT_ENV, serviceChatPath, type ServiceChildState, writeServiceState } from "../assistant/service-state";
import { KERYX_ACP_EXTENSION_METHODS } from "./profile";
import { ACP_AGENT_METHODS, ACP_CLIENT_METHODS, ACP_PROTOCOL_VERSION } from "./protocol";

type Id = string | number;

interface Frame {
  jsonrpc?: "2.0";
  id?: Id | null;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

/** One running chat process, as the host sees it: newline-delimited JSON-RPC both ways. */
export interface ChatConnection {
  readonly pid?: number;
  /** Write one frame (without its newline). */
  send(line: string): void;
  /** The child's stdout, one line at a time; ends when the child does. */
  readonly lines: AsyncIterable<string>;
  /** Resolves when the child has ended, with how: `code 0`, `signal SIGKILL`. */
  readonly exited: Promise<string>;
  /** Ask it to stop (SIGTERM: `keryx acp` shuts down its turns and MCP servers). */
  terminate(): void;
  /** Stop it now. */
  kill(): void;
}

export type ChatSpawn = () => ChatConnection;

/** The `initialize` client capability that tells the server its client is the assistant service (turns it starts are unwatched). */
export const ASSISTANT_SERVICE_CAPABILITY = "assistantService";

/** Backoff between child restarts; a child that ran for `stableMs` starts the sequence over. */
export const DEFAULT_RESTART_BACKOFF_MS: readonly number[] = [1_000, 2_000, 5_000, 10_000, 30_000];
export const DEFAULT_STABLE_MS = 60_000;
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 60_000;
const DEFAULT_STOP_GRACE_MS = 5_000;
const DEFAULT_BUSY_RETRY_MS = 1_000;
const DEFAULT_DESKTOP_WAIT_POLL_MS = 1_000;
/** The error a host request gets when the child ended before answering it. */
const CONNECTION_LOST = -32099;
const NOTE_QUOTE_MAX = 120;

export interface AssistantServiceOptions {
  /** The keryx config directory (the assistant directory's parent). The real one otherwise. */
  readonly dir?: string;
  /** Starts one chat process. */
  readonly spawn: ChatSpawn;
  /** The `cwd` of `session/new`/`session/load`; the assistant profile pins its workspace whatever is sent. */
  readonly cwd: string;
  /** The pid `service.json` names: the assistant process. */
  readonly pid?: number;
  readonly backoffMs?: readonly number[];
  readonly stableMs?: number;
  readonly handshakeTimeoutMs?: number;
  readonly stopGraceMs?: number;
  readonly busyRetryMs?: number;
  readonly desktopWaitPollMs?: number;
  /** Whether a chat Desktop spawned is open now (it reads the inbox): the service then waits. `chatListening` otherwise. */
  readonly desktopChatOpen?: () => boolean;
  readonly logError?: (line: string) => void;
  readonly onEvent?: (kind: string, detail: string) => void;
}

export interface AssistantServiceStatus {
  readonly state: ServiceChildState;
  readonly childPid?: number;
  readonly restarts: number;
  readonly sessionId?: string;
  readonly lastExit?: string;
}

export interface AssistantService {
  status(): AssistantServiceStatus;
  /** Texts waiting for their turn, oldest first. */
  queued(): readonly string[];
  /** Resolves once a child is connected, nothing is queued and no turn runs. */
  idle(): Promise<void>;
  stop(): Promise<void>;
}

interface ChatState {
  sessionId?: string;
  queue: string[];
  /** The text of the turn running now; still here on start means the last run ended inside that turn. */
  running?: string;
}

function readChatState(dir: string | undefined): ChatState {
  const read = readConfigFile(serviceChatPath(dir));
  if (!read.ok) return { queue: [] };
  try {
    const value = JSON.parse(read.text) as Partial<ChatState> | null;
    return {
      ...(typeof value?.sessionId === "string" && value.sessionId !== "" ? { sessionId: value.sessionId } : {}),
      queue: Array.isArray(value?.queue) ? value.queue.filter((text): text is string => typeof text === "string") : [],
      ...(typeof value?.running === "string" ? { running: value.running } : {}),
    };
  } catch {
    return { queue: [] };
  }
}

/** The quote of a dropped request in the owner's note: one line, clipped. */
function quoteOf(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length <= NOTE_QUOTE_MAX ? line : `${line.slice(0, NOTE_QUOTE_MAX - 1)}…`;
}

/** What the owner is told about a turn that a restart interrupted (ADR-0002, decision 1). */
export function interruptedNote(text: string): string {
  return `⚠️ The assistant restarted while it was working on "${quoteOf(text)}". That request was not run again; send it again if you still need it.`;
}

const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });

export function startAssistantService(options: AssistantServiceOptions): AssistantService {
  const dir = options.dir;
  const logError = options.logError ?? (() => undefined);
  const event = options.onEvent ?? (() => undefined);
  const backoff = options.backoffMs ?? DEFAULT_RESTART_BACKOFF_MS;
  const stableMs = options.stableMs ?? DEFAULT_STABLE_MS;
  const servicePid = options.pid ?? process.pid;
  const stopping = new AbortController();

  const chat = readChatState(dir);
  const persist = (): void => {
    try {
      writeOwnerOnlyFileAtomic(serviceChatPath(dir), `${JSON.stringify(chat)}\n`);
    } catch (error) {
      logError(`assistant service: the chat state was not written: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const tellOwner = (text: string): void => {
    try {
      queueMirror(dir, "note", text);
    } catch {
      logError("assistant service: a note for Telegram could not be queued");
    }
  };
  // The last run ended inside a turn: it is dropped, and the owner hears so.
  if (chat.running !== undefined) {
    tellOwner(interruptedNote(chat.running));
    event("turn-interrupted", "previous run");
    delete chat.running;
  }

  let state: ServiceChildState = "starting";
  let restarts = 0;
  let lastExit: string | undefined;
  let connection: ChatConnection | undefined;
  /** The child is connected and its session is open: turns may start. */
  let ready = false;
  let busyTimer: ReturnType<typeof setTimeout> | undefined;
  let idleWaiters: Array<() => void> = [];

  const publish = (): void => {
    try {
      writeServiceState(dir, {
        pid: servicePid,
        child: { ...(connection?.pid === undefined ? {} : { pid: connection.pid }), state, restarts, ...(lastExit === undefined ? {} : { lastExit }) },
      });
    } catch (error) {
      logError(`assistant service: service.json was not written: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  persist();
  publish();

  // Requests the host sent on the current connection.
  let seq = 0;
  const waits = new Map<string, (frame: Frame) => void>();
  const send = (frame: Frame): void => {
    connection?.send(JSON.stringify({ jsonrpc: "2.0", ...frame }));
  };
  const request = (method: string, params: Record<string, unknown>): Promise<Frame> => {
    seq += 1;
    const id = `svc-${seq}`;
    return new Promise((resolve) => {
      waits.set(id, resolve);
      send({ id, method, params });
    });
  };
  const failWaits = (why: string): void => {
    const pending = [...waits.values()];
    waits.clear();
    for (const resolve of pending) resolve({ error: { code: CONNECTION_LOST, message: why } });
  };

  const settleIdle = (): void => {
    if (!ready || chat.running !== undefined || chat.queue.length > 0) return;
    const waiters = idleWaiters;
    idleWaiters = [];
    for (const resolve of waiters) resolve();
  };

  const drain = (): void => {
    if (!ready || chat.running !== undefined || stopping.signal.aborted || chat.sessionId === undefined) return;
    const text = chat.queue.shift();
    if (text === undefined) {
      settleIdle();
      return;
    }
    // At most once: the text is the running one from here, and a run that ends inside it does not run it again.
    chat.running = text;
    persist();
    const sessionId = chat.sessionId;
    void request(ACP_AGENT_METHODS.sessionPrompt, {
      sessionId,
      prompt: [{ type: "text", text }],
      // A turn nobody watches in an app: a card in it waits the permission/question wait, then is declined (ADR-0002, 2).
      _meta: { keryx: { unwatched: true } },
    }).then((reply) => {
      // A stop leaves the running text in the file: the next start tells the owner it was dropped.
      if (stopping.signal.aborted) return;
      const condition = (reply.error?.data as { condition?: unknown } | undefined)?.condition;
      if (condition === "session-busy") {
        // A turn the server started itself (a project's reply) holds the session: this text goes first once it ends.
        chat.queue.unshift(text);
        delete chat.running;
        persist();
        busyTimer = setTimeout(drain, options.busyRetryMs ?? DEFAULT_BUSY_RETRY_MS);
        busyTimer.unref?.();
        return;
      }
      delete chat.running;
      persist();
      if (reply.error?.code === CONNECTION_LOST) {
        tellOwner(interruptedNote(text));
        event("turn-interrupted", "child ended");
      } else if (reply.error !== undefined) {
        tellOwner(`⚠️ The assistant could not take "${quoteOf(text)}": ${reply.error.message}`);
        event("turn-refused", reply.error.message);
      }
      drain();
    });
  };

  const enqueue = (text: string): void => {
    if (text.trim() === "") return;
    chat.queue.push(text);
    persist();
    drain();
  };

  /** One frame from the child. */
  const onFrame = (frame: Frame): void => {
    const isResponse = frame.method === undefined && frame.id !== undefined && frame.id !== null;
    if (isResponse) {
      const resolve = waits.get(String(frame.id));
      if (resolve !== undefined) {
        waits.delete(String(frame.id));
        resolve(frame);
      }
      return;
    }
    if (frame.method === undefined || frame.id === undefined || frame.id === null) return; // a notification: nobody renders it
    if (frame.method === KERYX_ACP_EXTENSION_METHODS.assistantIncoming) {
      send({ id: frame.id, result: { accepted: true } });
      enqueue(typeof frame.params?.["text"] === "string" ? frame.params["text"] : "");
      return;
    }
    // A permission or a question of the chat: left open. The relay leg brings it to Telegram, or its wait runs out.
    if (frame.method === ACP_CLIENT_METHODS.sessionRequestPermission || frame.method === KERYX_ACP_EXTENSION_METHODS.askUser) return;
    send({ id: frame.id, error: { code: -32601, message: `${frame.method}: no app is attached to the assistant service` } });
  };

  const readLines = async (conn: ChatConnection): Promise<void> => {
    try {
      for await (const line of conn.lines) {
        if (line.trim() === "") continue;
        let frame: Frame;
        try {
          frame = JSON.parse(line) as Frame;
        } catch {
          logError(`assistant service: unreadable line from the chat process: ${line.slice(0, 120)}`);
          continue;
        }
        onFrame(frame);
      }
    } catch (error) {
      logError(`assistant service: reading the chat process failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  /** Initialize, then load the kept session or open a new one. Throws when the child cannot serve. */
  const handshake = async (): Promise<void> => {
    const init = await request(ACP_AGENT_METHODS.initialize, {
      protocolVersion: ACP_PROTOCOL_VERSION,
      clientCapabilities: { _meta: { keryx: { assistantIncoming: true, askUser: true, [ASSISTANT_SERVICE_CAPABILITY]: true } } },
    });
    if (init.error !== undefined) throw new Error(`initialize: ${init.error.message}`);
    if (chat.sessionId !== undefined) {
      const loaded = await request(ACP_AGENT_METHODS.sessionLoad, { sessionId: chat.sessionId, cwd: options.cwd, mcpServers: [] });
      if (loaded.error === undefined) return;
      if (loaded.error.code === CONNECTION_LOST) throw new Error(loaded.error.message);
      logError(`assistant service: the kept session could not be loaded, a new one starts: ${loaded.error.message}`);
      event("session-new", "load refused");
    }
    const created = await request(ACP_AGENT_METHODS.sessionNew, { cwd: options.cwd, mcpServers: [] });
    const id = (created.result as { sessionId?: unknown } | undefined)?.sessionId;
    if (typeof id !== "string") throw new Error(`session/new: ${created.error?.message ?? "no session id"}`);
    chat.sessionId = id;
    persist();
  };

  const desktopChatOpen = options.desktopChatOpen ?? (() => chatListening(dir, processIsAlive));

  /** One child's life: spawn, handshake, serve until it ends. Returns how long it ran. */
  const runChild = async (): Promise<number> => {
    const started = Date.now();
    const conn = options.spawn();
    connection = conn;
    state = "starting";
    publish();
    const reading = readLines(conn);
    let handshakeTimer: ReturnType<typeof setTimeout> | undefined;
    const handshakeTimeout = new Promise<never>((_, reject) => {
      handshakeTimer = setTimeout(() => reject(new Error("the chat process did not answer in time")), options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS);
    });
    try {
      await Promise.race([handshake(), handshakeTimeout, conn.exited.then((how) => Promise.reject(new Error(`the chat process ended (${how})`)))]);
      ready = true;
      state = "running";
      publish();
      event("child-ready", `${conn.pid ?? "?"} session ${chat.sessionId ?? "?"}`);
      drain();
    } catch (error) {
      logError(`assistant service: the chat process could not start: ${error instanceof Error ? error.message : String(error)}`);
      event("child-failed", error instanceof Error ? error.message : String(error));
      conn.kill();
    } finally {
      clearTimeout(handshakeTimer);
    }
    lastExit = await conn.exited;
    ready = false;
    failWaits(`the chat process ended (${lastExit})`);
    await reading;
    connection = undefined;
    if (!stopping.signal.aborted) event("child-exited", lastExit);
    return Date.now() - started;
  };

  const supervisor = (async (): Promise<void> => {
    let failures = 0;
    while (!stopping.signal.aborted) {
      // A chat Desktop spawned before the service started reads the inbox: two readers would split it. Wait it out.
      if (desktopChatOpen()) {
        if (state !== "waiting-for-desktop-chat") {
          state = "waiting-for-desktop-chat";
          publish();
          event("waiting-for-desktop-chat", "");
        }
        await sleep(options.desktopWaitPollMs ?? DEFAULT_DESKTOP_WAIT_POLL_MS, stopping.signal);
        continue;
      }
      let ran = 0;
      try {
        ran = await runChild();
      } catch (error) {
        logError(`assistant service: the chat process could not be started: ${error instanceof Error ? error.message : String(error)}`);
        connection = undefined;
      }
      if (stopping.signal.aborted) break;
      failures = ran >= stableMs ? 1 : failures + 1;
      restarts += 1;
      state = "restarting";
      publish();
      const wait = backoff[Math.min(failures - 1, backoff.length - 1)] ?? 30_000;
      event("child-restart", `in ${wait} ms`);
      await sleep(wait, stopping.signal);
    }
  })();

  return {
    status: () => ({
      state,
      restarts,
      ...(connection?.pid === undefined ? {} : { childPid: connection.pid }),
      ...(chat.sessionId === undefined ? {} : { sessionId: chat.sessionId }),
      ...(lastExit === undefined ? {} : { lastExit }),
    }),
    queued: () => [...chat.queue],
    idle: () =>
      new Promise((resolve) => {
        idleWaiters.push(resolve);
        settleIdle();
      }),
    async stop() {
      if (stopping.signal.aborted) return;
      stopping.abort();
      clearTimeout(busyTimer);
      const conn = connection;
      if (conn !== undefined) {
        conn.terminate();
        const grace = new Promise<"timeout">((resolve) => {
          const timer = setTimeout(() => resolve("timeout"), options.stopGraceMs ?? DEFAULT_STOP_GRACE_MS);
          timer.unref?.();
        });
        if ((await Promise.race([conn.exited, grace])) === "timeout") conn.kill();
      }
      await supervisor;
      state = "stopped";
      persist();
      removeServiceState(dir, servicePid);
    },
  };
}

/** A real `keryx acp --profile assistant` child: `argv[0]` is the program, its stdio the ACP wire. */
export function spawnChatChild(options: { argv: readonly string[]; env?: Record<string, string | undefined>; cwd?: string; onStderr?: (line: string) => void }): ChatConnection {
  const proc = Bun.spawn([...options.argv], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    // The child knows its service by this pid even past the CLI's own re-exec (see `SERVICE_PARENT_ENV`).
    env: { ...(options.env ?? process.env), [SERVICE_PARENT_ENV]: String(process.pid) },
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
  });
  const lines = async function* (stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
    const decoder = new TextDecoder();
    let buffered = "";
    for await (const chunk of stream) {
      buffered += decoder.decode(chunk, { stream: true });
      let newline = buffered.indexOf("\n");
      while (newline >= 0) {
        yield buffered.slice(0, newline);
        buffered = buffered.slice(newline + 1);
        newline = buffered.indexOf("\n");
      }
    }
    if (buffered !== "") yield buffered;
  };
  const onStderr = options.onStderr;
  if (onStderr !== undefined) {
    void (async () => {
      for await (const line of lines(proc.stderr)) onStderr(line);
    })().catch(() => undefined);
  } else {
    void proc.stderr.pipeTo(new WritableStream()).catch(() => undefined);
  }
  return {
    pid: proc.pid,
    send(line) {
      try {
        proc.stdin.write(`${line}\n`);
        void proc.stdin.flush();
      } catch {
        // The child is gone; its exit ends the connection.
      }
    },
    lines: lines(proc.stdout),
    exited: proc.exited.then((code) => (proc.signalCode !== null && proc.signalCode !== undefined ? `signal ${proc.signalCode}` : `code ${code}`)),
    terminate: () => proc.kill("SIGTERM"),
    kill: () => proc.kill("SIGKILL"),
  };
}

