// The internet as one device sees it. The browser sends every https request through a proxy here,
// and the proxy knows only the pretend services. So requests leave the app the real way (its own
// code, the browser's network, uploads and all), and nothing ever reaches the real internet: an
// address nobody plays is refused and fails the test.

import { readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import net from "node:net";
import { certificate } from "./builds";

export interface Asked {
  url: URL;
  method: string;
  headers: Headers;
  body: Blob | undefined;
}
/** Somebody who answers for one or more addresses. */
export type Service = (asked: Asked) => Promise<Response> | Response;

export interface Connection {
  proxy: string;
  /** Addresses that were asked for and that nobody plays. */
  strangers: string[];
  /** Answers that a pretend service failed to give. */
  failures: string[];
  close: () => Promise<void>;
}

const listening = (server: http.Server | https.Server): Promise<number> =>
  new Promise((done) => server.listen(0, "127.0.0.1", () => done((server.address() as AddressInfo).port)));

export async function connect(services: Record<string, Service>): Promise<Connection> {
  const strangers: string[] = [];
  const failures: string[] = [];

  const answer = async (req: http.IncomingMessage, res: http.ServerResponse): Promise<void> => {
    // One connection per request. When a connection that was used before breaks, the browser asks
    // again by itself, and the app would never hear of the failure that a journey is about.
    res.shouldKeepAlive = false;
    const cors = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Headers": req.headers["access-control-request-headers"] ?? "*",
      "Access-Control-Allow-Methods": "GET, POST, PATCH, PUT, DELETE",
    };
    if (req.method === "OPTIONS") return void res.writeHead(204, cors).end();
    const parts: Buffer[] = [];
    for await (const part of req) parts.push(part as Buffer);
    const url = new URL(req.url ?? "/", `https://${req.headers.host}`);
    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) if (typeof value === "string") headers.set(name, value);
    let given: Response;
    try {
      given = await services[url.hostname]({ url, method: req.method ?? "GET", headers, body: parts.length ? new Blob([Buffer.concat(parts)]) : undefined });
    } catch (e) {
      // A pretend service that throws plays a connection that broke.
      if (!(e instanceof TypeError)) failures.push(`${req.method} ${url.href}: ${String(e)}`);
      return void req.socket.destroy();
    }
    const body = Buffer.from(await given.arrayBuffer());
    res.writeHead(given.status, { ...cors, "Content-Type": given.headers.get("Content-Type") ?? "application/octet-stream" }).end(body);
  };

  const secure = https.createServer({ key: readFileSync(certificate.key), cert: readFileSync(certificate.cert) }, (req, res) => void answer(req, res));
  const securePort = await listening(secure);
  const open = new Set<net.Socket>();
  const proxy = http.createServer((_req, res) => void res.writeHead(502).end());
  proxy.on("connect", (req: http.IncomingMessage, socket: net.Socket, head: Buffer) => {
    socket.on("error", () => socket.destroy());
    const host = (req.url ?? "").split(":")[0];
    if (!(host in services)) {
      strangers.push(host);
      return void socket.end("HTTP/1.1 502 Nobody plays this address\r\n\r\n");
    }
    const inner = net.connect(securePort, "127.0.0.1", () => {
      socket.write("HTTP/1.1 200 OK\r\n\r\n");
      inner.write(head);
      inner.pipe(socket).pipe(inner);
    });
    inner.on("error", () => socket.destroy());
    socket.on("close", () => inner.destroy());
    for (const s of [socket, inner]) {
      open.add(s);
      s.on("close", () => open.delete(s));
    }
  });
  const proxyPort = await listening(proxy);

  return {
    proxy: `http://127.0.0.1:${proxyPort}`,
    strangers,
    failures,
    close: async () => {
      for (const s of open) s.destroy();
      await Promise.all([proxy, secure].map((s) => new Promise((done) => s.close(done))));
    },
  };
}
