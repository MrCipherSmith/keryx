import { afterEach, describe, expect, test } from "bun:test";
import net from "node:net";
import { PassThrough } from "node:stream";
import { encodeFrame, FRAME, FrameReader, startGate, startRelay } from "./mux";

const cleanup: (() => void)[] = [];
afterEach(() => { for (const stop of cleanup.splice(0)) stop(); });

/** A gate and a relay joined by two small pipes, in front of `server`. */
async function joined(server: net.Server): Promise<number> {
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const up = new PassThrough({ highWaterMark: 4096 });
  const back = new PassThrough({ highWaterMark: 4096 });
  const gate = await startGate({ port: 0, host: "127.0.0.1", input: back, output: up });
  const relay = startRelay({ port: (server.address() as net.AddressInfo).port, input: up, output: back, onEnd: () => {} });
  cleanup.push(() => { gate.close(); relay.close(); server.close(); });
  return gate.port;
}

describe("frames", () => {
  test("survive any split of the stream", () => {
    const stream = Buffer.concat([encodeFrame(FRAME.open, 7), encodeFrame(FRAME.data, 7, Buffer.from("hello")), encodeFrame(FRAME.end, 4_000_000_000)]);
    const reader = new FrameReader();
    const seen = [...stream].flatMap((byte) => reader.push(Buffer.from([byte])).map((f) => [f.type, f.id, f.payload.toString()]));
    expect(seen).toEqual([[FRAME.open, 7, ""], [FRAME.data, 7, "hello"], [FRAME.end, 4_000_000_000, ""]]);
  });
  test("an unknown type or a payload over the limit is refused", () => {
    expect(() => new FrameReader().push(encodeFrame(9, 1))).toThrow("broken frame");
    const long = encodeFrame(FRAME.data, 1);
    long.writeUInt32BE(50_000_000, 5);
    expect(() => new FrameReader().push(long)).toThrow("broken frame");
  });
});

test("a gate that opens connections without end is cut off", async () => {
  const server = net.createServer(() => {});
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const input = new PassThrough();
  const ended = new Promise<Error | undefined>((done) => {
    const relay = startRelay({ port: (server.address() as net.AddressInfo).port, input, output: new PassThrough(), onEnd: done });
    cleanup.push(() => { relay.close(); server.close(); });
  });
  for (let id = 1; id <= 300; id++) input.write(encodeFrame(FRAME.open, id));
  expect((await ended)?.message).toBe("too many connections");
});

describe("gate and relay", () => {
  test("carry several requests at once, each to its own answer", async () => {
    const port = await joined(net.createServer({ allowHalfOpen: true }, (socket) => {
      const parts: Buffer[] = [];
      socket.on("data", (chunk) => parts.push(chunk as Buffer));
      socket.on("end", () => socket.end(Buffer.concat(parts).toString().toUpperCase()));
    }));
    const ask = (text: string): Promise<string> => new Promise((resolve, reject) => {
      const socket = net.connect({ port, host: "127.0.0.1", allowHalfOpen: true }, () => socket.end(text));
      let out = "";
      socket.on("data", (chunk) => { out += String(chunk); });
      socket.on("end", () => resolve(out));
      socket.on("error", reject);
    });
    const texts = Array.from({ length: 20 }, (_, i) => `request-${i}-${"x".repeat(i * 3000)}`);
    expect(await Promise.all(texts.map(ask))).toEqual(texts.map((text) => text.toUpperCase()));
  });

  test("pass a streamed answer on part by part", async () => {
    let release: () => void = () => {};
    const second = new Promise<void>((done) => { release = done; });
    const port = await joined(net.createServer((socket) => {
      socket.write("one");
      void second.then(() => socket.end("two"));
    }));
    const socket = net.connect(port, "127.0.0.1");
    const first = await new Promise<string>((done) => socket.once("data", (chunk) => done(String(chunk))));
    expect(first).toBe("one"); // Arrived while the answer was still open.
    const rest = new Promise<string>((done) => socket.once("data", (chunk) => done(String(chunk))));
    release();
    expect(await rest).toBe("two");
  });

  test("a large answer arrives whole at a slow reader", async () => {
    const size = 6_000_000;
    const port = await joined(net.createServer((socket) => { socket.end(Buffer.alloc(size, 97)); }));
    const socket = net.connect(port, "127.0.0.1");
    let got = 0;
    await new Promise<void>((done) => {
      socket.on("data", (chunk) => {
        got += chunk.length;
        socket.pause();
        setTimeout(() => socket.resume(), 1);
      });
      socket.on("close", () => done());
    });
    expect(got).toBe(size);
  });

  test("a client that leaves ends its request at the model", async () => {
    let ended: () => void = () => {};
    const closed = new Promise<void>((done) => { ended = done; });
    const port = await joined(net.createServer((socket) => { socket.write("x"); socket.on("close", () => ended()); socket.on("error", () => {}); }));
    const socket = net.connect(port, "127.0.0.1");
    await new Promise((done) => socket.once("data", done));
    socket.destroy();
    await closed;
  });
});
