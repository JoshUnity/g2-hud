import http from "node:http";
import type { AddressInfo } from "node:net";
import { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import { memoryRelay, type MemoryRelay } from "./src/relay";

/**
 * The mailbox relay on plain Node `http`, for end-to-end tests without Cloudflare: the same handler as the Worker,
 * over in-memory rooms (gone when the process stops). Loopback only.
 *
 *   npm run mailbox:dev            # http://127.0.0.1:8790
 *   MAILBOX_PORT=9000 npm run mailbox:dev
 */

export type DevServer = { origin: string; relay: MemoryRelay; close: () => Promise<void> };

export async function startDevServer(options: { port?: number; host?: string; log?: boolean } = {}): Promise<DevServer> {
  const { port = 8790, host = "127.0.0.1", log = false } = options;
  const relay = memoryRelay(Date.now, log ? (line) => process.stderr.write(`${new Date().toISOString()} ${JSON.stringify(line)}\n`) : undefined);
  const server = http.createServer(async (req, res) => {
    try {
      const method = req.method ?? "GET";
      const headers = new Headers();
      for (const [name, value] of Object.entries(req.headers)) if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
      const hasBody = !["GET", "HEAD", "OPTIONS", "DELETE"].includes(method);
      const init = { method, headers, ...(hasBody ? { body: Readable.toWeb(req), duplex: "half" } : {}) };
      const response = await relay.handle(new Request(`http://${host}${req.url ?? "/"}`, init as RequestInit));
      const body = Buffer.from(await response.arrayBuffer());
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(body);
    } catch (error) {
      process.stderr.write(`mailbox dev: ${error instanceof Error ? error.message : String(error)}\n`);
      if (!res.headersSent) res.writeHead(500, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
      res.end(JSON.stringify({ error: "Internal error." }));
    }
  });
  const sweep = setInterval(() => relay.sweep(), 60 * 60 * 1000);
  sweep.unref();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, resolve);
  });
  const address = server.address() as AddressInfo;
  return {
    origin: `http://${host}:${address.port}`,
    relay,
    close: () =>
      new Promise<void>((resolve, reject) => {
        clearInterval(sweep);
        server.closeAllConnections();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = await startDevServer({ port: Number(process.env.MAILBOX_PORT ?? 8790), log: true });
  process.stderr.write(`mailbox relay (in memory) on ${server.origin}\n`);
}
