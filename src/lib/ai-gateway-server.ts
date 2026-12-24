import http from "node:http";
import { AI_GATEWAY_PORT, bodyLimitFor, handleGatewayRequest, preAuthorize } from "./ai-gateway";
import { gatewayDeps } from "./claude-live";
import { bindAddress } from "./ollama-env";
import { bridgeAddress } from "./ollama-live";

export interface GatewayState {
  listening: boolean;
  address: string | null;
  error: string | null;
}

const MAX_CONNECTIONS = 64;
/** Time to receive a whole request (not to answer it: answers can take minutes). */
const REQUEST_RECEIVE_MS = 30_000;
const HEADERS_MS = 10_000;
/** When the address cannot be used yet (Docker's bridge not up at boot on Linux), try again this often. */
const RETRY_MS = 15_000;
/** A little more than the limit is read and thrown away, so the app gets a clean 413 instead of a reset connection. */
const DRAIN_EXTRA_BYTES = 2 * 1024 * 1024;
/** All request bodies held at once, together, so a burst of large files cannot use up this computer's memory. */
const MAX_HELD_BYTES = 64 * 1024 * 1024;
let heldBytes = 0;

const globalGateway = globalThis as typeof globalThis & { __renverAiGateway?: { server: http.Server; state: GatewayState } };

const SECURITY_HEADERS = {
  "Content-Type": "application/json; charset=utf-8",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

function send(response: http.ServerResponse, status: number, body: unknown): void {
  if (response.headersSent || response.destroyed) return;
  response.writeHead(status, SECURITY_HEADERS);
  response.end(JSON.stringify(body));
}

/** Answers, then closes the connection instead of reading the rest of the request. */
function sendAndClose(request: http.IncomingMessage, response: http.ServerResponse, status: number, body: unknown): void {
  response.setHeader("Connection", "close");
  response.on("finish", () => request.destroy());
  send(response, status, body);
}

type BodyRead = { ok: true; body: string; held: number } | { ok: false; status: 413 | 503; held: number };

/**
 * Reads the body up to `limit`. A larger body is read a little further but not kept, and is refused with 413; a body
 * declared far larger is refused at once. When all bodies held at once would pass MAX_HELD_BYTES, it is refused with 503.
 * `held` is what this request added to heldBytes; the caller gives it back when the request is done.
 */
function readBody(request: http.IncomingMessage, limit: number): Promise<BodyRead> {
  return new Promise((resolve) => {
    let size = 0;
    let held = 0;
    let done = false;
    const chunks: Buffer[] = [];
    const finish = (result: BodyRead) => {
      if (done) return;
      done = true;
      resolve(result);
    };
    const declared = Number(request.headers["content-length"] ?? 0);
    if (declared > limit + DRAIN_EXTRA_BYTES) return finish({ ok: false, status: 413, held });
    request.on("data", (chunk: Buffer) => {
      if (done) return;
      size += chunk.length;
      if (size > limit + DRAIN_EXTRA_BYTES) return finish({ ok: false, status: 413, held });
      if (size > limit) return;
      if (heldBytes + chunk.length > MAX_HELD_BYTES) return finish({ ok: false, status: 503, held });
      heldBytes += chunk.length;
      held += chunk.length;
      chunks.push(chunk);
    });
    request.on("end", () => finish(size > limit ? { ok: false, status: 413, held } : { ok: true, body: Buffer.concat(chunks).toString("utf8"), held }));
    request.on("error", () => finish({ ok: false, status: 413, held }));
  });
}

async function onRequest(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
  try {
    const deps = gatewayDeps();
    const who = { authorization: request.headers.authorization ?? null, origin: typeof request.headers.origin === "string" ? request.headers.origin : null };
    // Nobody without a token gets the body read at all.
    const allowed = preAuthorize(who, deps);
    if (!allowed.ok) return sendAndClose(request, response, allowed.response.status, allowed.response.body);

    const read = await readBody(request, bodyLimitFor(deps.allowsFiles(allowed.projectId)));
    response.on("close", () => {
      heldBytes -= read.held;
    });
    if (!read.ok) {
      const error = read.status === 413 ? "The request is too large." : "Too many large requests at once. Try again shortly.";
      return sendAndClose(request, response, read.status, { ok: false, error });
    }
    const body = read.body;

    // If the app hangs up, stop working on its request.
    const hangUp = new AbortController();
    response.on("close", () => {
      if (!response.writableFinished) hangUp.abort();
    });
    const url = new URL(request.url ?? "/", "http://gateway.local");
    const result = await handleGatewayRequest({ method: request.method ?? "GET", path: url.pathname, ...who, body, signal: hangUp.signal }, deps);
    send(response, result.status, result.body);
  } catch {
    // Never echo the request: it may hold an app's private data.
    send(response, 500, { ok: false, error: "The AI gateway failed to handle the request." });
  }
}

function listen(server: http.Server, state: GatewayState): void {
  const host = bindAddress(process.platform, process.platform === "linux" ? bridgeAddress() : null);
  state.address = `${host}:${AI_GATEWAY_PORT}`;
  server.listen(AI_GATEWAY_PORT, host);
}

/**
 * Starts the private AI address once. It listens only where containers can reach it (this computer on Windows and macOS,
 * the Docker bridge on Linux): not on every network, and not through the panel or its Cloudflare tunnel. If the address
 * cannot be used yet, it keeps trying.
 */
export function startAiGateway(): GatewayState {
  if (globalGateway.__renverAiGateway) return globalGateway.__renverAiGateway.state;
  const state: GatewayState = { listening: false, address: null, error: null };
  const server = http.createServer((request, response) => void onRequest(request, response));
  server.maxConnections = MAX_CONNECTIONS;
  server.requestTimeout = REQUEST_RECEIVE_MS;
  server.headersTimeout = HEADERS_MS;
  server.on("listening", () => {
    state.listening = true;
    state.error = null;
  });
  server.on("error", (error: NodeJS.ErrnoException) => {
    state.listening = false;
    const message = error.code === "EADDRINUSE" ? `Port ${AI_GATEWAY_PORT} is already in use by another program.` : error.message;
    if (message !== state.error) process.stdout.write(`[renver] AI gateway: ${message} (trying again every ${RETRY_MS / 1000} s)\n`);
    state.error = message;
    setTimeout(() => listen(server, state), RETRY_MS).unref();
  });
  listen(server, state);
  globalGateway.__renverAiGateway = { server, state };
  return state;
}

export function aiGatewayState(): GatewayState {
  return globalGateway.__renverAiGateway?.state ?? { listening: false, address: null, error: "Not started." };
}
