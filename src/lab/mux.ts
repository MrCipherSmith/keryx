// Carries TCP connections over one pair of pipes. With the model on the Mac, `model-gate` stands in the closed Docker
// network and has no way out of it: keryx on the Mac starts it with `docker run -i` and joins its stdin and stdout to the
// port of the model. The gate never names a destination, so a broken gate reaches the model and nothing else.
//
// Frame: type (1 byte), connection id (4 bytes), payload length (4 bytes), payload.
// A receiver that cannot write stops reading the whole pipe until it can. One slow reader therefore holds the others up;
// the lab has one user, and its death (`close`) lets the pipe go on.

import net from "node:net";
import type { Readable, Writable } from "node:stream";

export const FRAME = { open: 1, data: 2, end: 3, close: 4 } as const;
const HEADER = 9;
const MAX_PAYLOAD = 1024 * 1024;
const MAX_CONNECTIONS = 64;
/** Far above what paused connections can still add. */
const MAX_WAITING = 64 * 1024 * 1024;

export interface Frame {
  readonly type: number;
  readonly id: number;
  readonly payload: Buffer;
}

export function encodeFrame(type: number, id: number, payload: Uint8Array = Buffer.alloc(0)): Buffer {
  const out = Buffer.allocUnsafe(HEADER + payload.length);
  out.writeUInt8(type, 0);
  out.writeUInt32BE(id, 1);
  out.writeUInt32BE(payload.length, 5);
  out.set(payload, HEADER);
  return out;
}

export class FrameReader {
  private rest: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): Frame[] {
    this.rest = this.rest.length === 0 ? chunk : Buffer.concat([this.rest, chunk]);
    const frames: Frame[] = [];
    let at = 0;
    while (this.rest.length - at >= HEADER) {
      const type = this.rest.readUInt8(at);
      const length = this.rest.readUInt32BE(at + 5);
      if (type < FRAME.open || type > FRAME.close || length > MAX_PAYLOAD) throw new Error("broken frame");
      if (this.rest.length - at < HEADER + length) break;
      frames.push({ type, id: this.rest.readUInt32BE(at + 1), payload: this.rest.subarray(at + HEADER, at + HEADER + length) });
      at += HEADER + length;
    }
    this.rest = this.rest.subarray(at);
    return frames;
  }
}

/** Closes after what was already written has gone out: the other side closes as soon as it has sent its last byte. */
function finishAndClose(socket: net.Socket): void {
  if (socket.writableLength === 0) { socket.end(); socket.destroy(); return; }
  socket.end(() => socket.destroy());
}

class Side {
  private readonly sockets = new Map<number, net.Socket>();
  private readonly blocked = new Set<net.Socket>();
  private readonly reader = new FrameReader();
  private outputFull = false;

  constructor(
    private readonly input: Readable,
    private readonly output: Writable,
    private readonly onOpen: ((id: number) => net.Socket) | undefined,
    private readonly fail: (error: Error) => void,
  ) {
    input.on("data", (chunk: Buffer) => this.receive(chunk));
    input.on("error", fail);
    output.on("error", fail);
    output.on("drain", () => {
      this.outputFull = false;
      for (const socket of this.sockets.values()) socket.resume();
    });
  }

  /** Sockets that are not closed yet, also those whose connection is already over for the other side. */
  open = 0;

  attach(id: number, socket: net.Socket): void {
    this.sockets.set(id, socket);
    this.open += 1;
    socket.on("data", (chunk: Buffer) => {
      for (let at = 0; at < chunk.length; at += MAX_PAYLOAD) this.send(FRAME.data, id, chunk.subarray(at, at + MAX_PAYLOAD));
    });
    socket.on("end", () => this.send(FRAME.end, id));
    socket.on("drain", () => this.release(socket));
    socket.on("error", () => { /* `close` follows. */ });
    socket.on("close", () => {
      this.open -= 1;
      this.release(socket);
      if (this.sockets.delete(id)) this.send(FRAME.close, id);
    });
    if (this.outputFull) socket.pause();
  }

  closeAll(): void {
    for (const socket of this.sockets.values()) socket.destroy();
  }

  send(type: number, id: number, payload?: Uint8Array): void {
    if (this.output.write(encodeFrame(type, id, payload))) return;
    this.outputFull = true;
    for (const socket of this.sockets.values()) socket.pause();
    if (this.output.writableLength > MAX_WAITING) this.fail(new Error("the other side does not read"));
  }

  private release(socket: net.Socket): void {
    if (this.blocked.delete(socket) && this.blocked.size === 0) this.input.resume();
  }

  private receive(chunk: Buffer): void {
    let frames: Frame[];
    try { frames = this.reader.push(chunk); } catch (error) { this.fail(error as Error); return; }
    for (const frame of frames) {
      if (frame.type === FRAME.open) {
        if (this.onOpen === undefined || this.sockets.has(frame.id)) { this.fail(new Error("unexpected open frame")); return; }
        // The gate keeps to its limit itself. Ours is wider, because a connection can close here later than there.
        if (this.open >= 4 * MAX_CONNECTIONS) { this.fail(new Error("too many connections")); return; }
        this.attach(frame.id, this.onOpen(frame.id));
        continue;
      }
      const socket = this.sockets.get(frame.id);
      if (socket === undefined) continue; // The other side had not seen our `close` yet.
      if (frame.type === FRAME.end) socket.end();
      else if (frame.type === FRAME.close) { this.sockets.delete(frame.id); this.release(socket); finishAndClose(socket); }
      // Copied: the frame points into the reader's buffer.
      else if (!socket.write(Buffer.from(frame.payload))) { this.blocked.add(socket); this.input.pause(); }
    }
  }
}

/** The side in the closed network: accepts connections and hands them to the other side. */
export function startGate(options: { readonly port: number; readonly host: string; readonly input: Readable; readonly output: Writable }): Promise<{ readonly port: number; readonly closed: Promise<void>; close(): void }> {
  return new Promise((resolve, reject) => {
    let next = 1;
    let finish: () => void = () => {};
    const closed = new Promise<void>((done) => { finish = done; });
    const server = net.createServer({ allowHalfOpen: true }, (socket) => {
      if (side.open >= MAX_CONNECTIONS) { socket.destroy(); return; }
      const id = next++;
      side.send(FRAME.open, id);
      side.attach(id, socket);
    });
    const close = (): void => { server.close(); side.closeAll(); finish(); };
    const side = new Side(options.input, options.output, undefined, close);
    options.input.on("end", close);
    server.on("error", reject);
    server.listen(options.port, options.host, () => resolve({ port: (server.address() as net.AddressInfo).port, closed, close }));
  });
}

/** The side on the computer: every connection of the gate becomes one to `port` on 127.0.0.1. */
export function startRelay(options: { readonly port: number; readonly input: Readable; readonly output: Writable; readonly onEnd: (error?: Error) => void }): { close(): void } {
  const side = new Side(
    options.input,
    options.output,
    () => net.connect({ host: "127.0.0.1", port: options.port, allowHalfOpen: true }),
    (error) => { side.closeAll(); options.onEnd(error); },
  );
  options.input.on("end", () => { side.closeAll(); options.onEnd(); });
  return { close: () => side.closeAll() };
}
