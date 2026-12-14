/**
 * A static file server on 127.0.0.1 for one directory, for the site check
 * and for the sources test (standing in for the real hosts).
 */
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { extname, join, normalize, relative, sep } from "node:path";

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".avif": "image/avif", ".ico": "image/x-icon", ".woff": "font/woff",
  ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf", ".pdf": "application/pdf", ".txt": "text/plain; charset=utf-8", ".md": "text/markdown; charset=utf-8",
  ".csv": "text/csv; charset=utf-8", ".xml": "application/xml", ".webmanifest": "application/manifest+json",
};

export interface StaticServer {
  origin: string;
  /** Every path asked for, with the status served. */
  log: Array<{ path: string; status: number }>;
  close(): Promise<void>;
}

/** Serve `dir`; `routes` maps a URL path to a file elsewhere (the sources test serves several hosts' paths). */
export async function serveStatic(dir: string, routes: Record<string, string> = {}): Promise<StaticServer> {
  const log: StaticServer["log"] = [];
  const server: Server = createServer((request, response) => {
    let path = "/";
    try {
      path = decodeURIComponent(new URL(request.url ?? "/", "http://localhost").pathname);
    } catch {
      path = "/";
    }
    let file: string | undefined = routes[path];
    if (!file) {
      const full = normalize(join(dir, path));
      const inside = !relative(dir, full).startsWith("..") && !relative(dir, full).includes(`..${sep}`);
      file = inside ? full : undefined;
      if (file && existsSync(file) && statSync(file).isDirectory()) file = join(file, "index.html");
    }
    if (!file || !existsSync(file) || !statSync(file).isFile()) {
      log.push({ path, status: 404 });
      response.writeHead(404, { "content-type": "text/plain" });
      response.end("not found");
      return;
    }
    log.push({ path, status: 200 });
    response.writeHead(200, { "content-type": TYPES[extname(file).toLowerCase()] ?? "application/octet-stream", "content-length": statSync(file).size });
    createReadStream(file).pipe(response);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const { port } = server.address() as AddressInfo;
  return {
    origin: `http://127.0.0.1:${port}`,
    log,
    close: () => new Promise<void>((done) => {
      server.closeAllConnections?.();
      server.close(() => done());
    }),
  };
}
