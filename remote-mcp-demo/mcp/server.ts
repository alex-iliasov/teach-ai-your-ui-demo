import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { Readable } from "node:stream";
import { createStorybookMcpHandler } from "@storybook/mcp";

import type { McpConfig } from "./config.ts";
import { createManifestProvider } from "./manifest-provider.ts";

const HEALTH_PATH = "/health";

/** Node headers → WHATWG `Headers`, keeping repeated entries. */
function toHeaders(nodeHeaders: IncomingMessage["headers"]): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(nodeHeaders)) {
    if (value === undefined) {
      continue;
    }
    if (Array.isArray(value)) {
      value.forEach((item) => headers.append(key, item));
    } else {
      headers.set(key, value);
    }
  }
  return headers;
}

/** Buffers the request body; GET/HEAD never carry one. */
async function readBody(req: IncomingMessage): Promise<BodyInit | null> {
  if (req.method === "GET" || req.method === "HEAD") {
    return null;
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(chunk as Buffer);
  }
  const buffer = Buffer.concat(chunks);
  return buffer.length > 0 ? buffer : null;
}

/** Adapts a Node request into a WHATWG `Request` for the fetch-shaped MCP handler. */
async function toWebRequest(req: IncomingMessage): Promise<Request> {
  const host = req.headers.host ?? "localhost";
  return new Request(new URL(req.url ?? "/", `http://${host}`), {
    method: req.method,
    headers: toHeaders(req.headers),
    body: await readBody(req),
  });
}

/** Streams a WHATWG `Response` back to the Node response. */
async function writeWebResponse(
  web: Response,
  res: ServerResponse
): Promise<void> {
  res.statusCode = web.status;
  web.headers.forEach((value, key) => res.setHeader(key, value));
  if (web.body) {
    Readable.fromWeb(web.body as import("node:stream/web").ReadableStream).pipe(
      res
    );
  } else {
    res.end();
  }
}

async function handleRequest(
  config: McpConfig,
  mcpHandler: (req: Request) => Promise<Response>,
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  try {
    if (
      new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`)
        .pathname === HEALTH_PATH
    ) {
      res.statusCode = 200;
      res.setHeader("content-type", "text/plain; charset=utf-8");
      res.end("ok");
      return;
    }
    if (config.logRequests) {
      console.log(`[mcp] ${req.method} ${req.url}`);
    }
    await writeWebResponse(await mcpHandler(await toWebRequest(req)), res);
  } catch (error) {
    console.error("[mcp] failed to handle request:", error);
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader("content-type", "text/plain; charset=utf-8");
      res.end("Internal Server Error");
    } else {
      res.end();
    }
  }
}

/**
 * Starts the service and resolves with the running Node server. Binds to loopback;
 * pass `port: 0` in the config to let the OS pick a port (tests).
 */
export async function startServer(
  config: McpConfig,
  host = "127.0.0.1"
): Promise<Server> {
  const mcpHandler = await createStorybookMcpHandler({
    manifestProvider: createManifestProvider(config),
  });
  const server = createServer((req, res) => {
    void handleRequest(config, mcpHandler, req, res);
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, host, resolve);
  });
  const address = server.address();
  const boundPort =
    address && typeof address === "object" ? address.port : config.port;
  console.log(`[mcp] listening on http://${host}:${boundPort}`);
  console.log(`[mcp] storybook root: ${config.root}`);
  return server;
}
