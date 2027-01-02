// The only way out for the container that downloads the packages of a project (`--with-deps`): a proxy that opens TLS
// connections to the servers the person agreed to, and nothing else. Lock files can name a server in more ways than
// keryx can read, and a hostile one may even start a program, so the limit is on the network, not in the reading.

import net from "node:net";

export const GATE_PORT = 3128;
const MAX_HEAD = 16 * 1024;
const SETUP_MS = 30_000;

export interface DepsGateOptions {
  /** `host` or `host:port`, as in an address; the port is 443 without one. */
  readonly hosts: readonly string[];
  readonly port?: number;
  /** The proxy of this computer, when Docker is set to use one: `http://[user:password@]host:port`. */
  readonly upstream?: string | undefined;
  /** Called once for every other place somebody asked for. */
  readonly onRefused: (place: string) => void;
}

const withPort = (host: string): string => (/:\d+$/.test(host) ? host : `${host}:443`).toLowerCase();

/** Collect bytes up to the empty line that ends an HTTP head. */
function readHead(socket: net.Socket, done: (head: string, rest: Buffer) => void): void {
  let seen = Buffer.alloc(0);
  const take = (chunk: Buffer): void => {
    seen = Buffer.concat([seen, chunk]);
    const end = seen.indexOf("\r\n\r\n");
    if (end < 0) { if (seen.length > MAX_HEAD) socket.destroy(); return; }
    socket.off("data", take);
    socket.pause();
    done(seen.subarray(0, end).toString("latin1"), seen.subarray(end + 4));
  };
  socket.on("data", take);
}

export function startDepsGate(options: DepsGateOptions): Promise<net.Server> {
  const allowed = new Set(options.hosts.map(withPort));
  const refused = new Set<string>();
  const upstream = options.upstream === undefined || options.upstream === "" ? undefined : new URL(options.upstream);
  if (upstream !== undefined && upstream.protocol !== "http:") throw new Error("The proxy of Docker must have an http:// address.");

  const server = net.createServer((client) => {
    client.on("error", () => client.destroy());
    client.setTimeout(SETUP_MS, () => client.destroy());
    readHead(client, (head, early) => {
      const [method = "", target = ""] = head.split("\r\n", 1)[0]!.split(" ");
      const place = method === "CONNECT" ? target.toLowerCase() : URL.canParse(target) ? `${new URL(target).protocol}//${new URL(target).host}` : "an unreadable address";
      if (method !== "CONNECT" || !allowed.has(place)) {
        const name = place.replace(/:443$/, "").slice(0, 200);
        if (refused.size < 20 && !refused.has(name)) { refused.add(name); options.onRefused(name); }
        client.end("HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
        client.resume();
        return;
      }
      const colon = place.lastIndexOf(":");
      const remote = upstream === undefined
        ? net.connect({ host: place.slice(0, colon).replace(/^\[|\]$/g, ""), port: Number(place.slice(colon + 1)) })
        : net.connect({ host: upstream.hostname, port: Number(upstream.port || 80) });
      let joined = false;
      const join = (rest: Buffer): void => {
        joined = true;
        client.setTimeout(0);
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (rest.length > 0) client.write(rest);
        if (early.length > 0) remote.write(early);
        remote.pipe(client);
        client.pipe(remote);
      };
      remote.on("error", () => { if (joined) client.destroy(); else client.end("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"); });
      remote.on("close", () => client.destroySoon());
      client.on("close", () => remote.destroy());
      if (upstream === undefined) { remote.once("connect", () => join(Buffer.alloc(0))); return; }
      const login = upstream.username === "" ? "" : `Proxy-Authorization: Basic ${Buffer.from(`${decodeURIComponent(upstream.username)}:${decodeURIComponent(upstream.password)}`).toString("base64")}\r\n`;
      remote.write(`CONNECT ${place} HTTP/1.1\r\nHost: ${place}\r\n${login}\r\n`);
      readHead(remote, (answer, rest) => {
        if (/^HTTP\/1\.[01] 200\b/.test(answer)) join(rest);
        else { client.end("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"); remote.destroy(); }
      });
    });
  });
  return new Promise((done, fail) => {
    server.once("error", fail);
    server.listen(options.port ?? GATE_PORT, "0.0.0.0", () => done(server));
  });
}
