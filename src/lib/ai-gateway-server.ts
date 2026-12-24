import http from "node:http";
import { AI_GATEWAY_PORT, MAX_BODY_BYTES, handleGatewayRequest, preAuthorize } from "./ai-gateway";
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
const DRAIN_LIMIT_BYTES = 8 * MAX_BODY_BYTES;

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

/**
 * Reads the body up to MAX_BODY_BYTES. A larger body is read to the end but not kept (up to DRAIN_LIMIT_BYTES), and the
 * answer is null. A body declared larger than that is refused at once.
 */
function readBody(request: http.IncomingMessage): Promise<string | null> {
  return new Promise((resolve) => {
    let size = 0;
    const chunks: Buffer[] = [];
    const declared = Number(request.headers["content-length"] ?? 0);
    if (declared > DRAIN_LIMIT_BYTES) return resolve(null);
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= MAX_BODY_BYTES) chunks.push(chunk);
      if (size > DRAIN_LIMIT_BYTES) resolve(null);
    });
    request.on("end", () => resolve(size > MAX_BODY_BYTES ? null : Buffer.concat(chunks).toString("utf8")));
    request.on("error", () => resolve(null));
  });
}

async function onRequest(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
  try {
    const deps = gatewayDeps();
    const who = { authorization: request.headers.authorization ?? null, origin: typeof request.headers.origin === "string" ? request.headers.origin : null };
    // Nobody without a token gets the body read at all.
    const allowed = preAuthorize(who, deps);
    if (!allowed.ok) return sendAndClose(request, response, allowed.response.status, allowed.response.body);

    const body = await readBody(request);
    if (body === null) return sendAndClose(request, response, 413, { ok: false, error: "The request is too large." });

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
