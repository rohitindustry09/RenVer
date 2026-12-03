/**
 * Who may read /api/ai/status without signing in: a program on this machine or in a Docker container, reaching the panel
 * directly. Anything that came through a proxy (Caddy, a Cloudflare tunnel) carries a public client address or a public
 * host name, so the internet cannot read it. The answer holds nothing sensitive in any case.
 */

interface HeaderReader {
  get(name: string): string | null;
}

/**
 * Headers only a proxy or tunnel adds. Next.js itself puts x-forwarded-for and x-forwarded-host on every direct
 * connection (holding the caller's own address), so those are judged by what they say, not by being there.
 */
const PROXY_ONLY_HEADERS = ["cf-connecting-ip", "true-client-ip", "forwarded"];
const LOCAL_NAMES = new Set(["host.docker.internal", "localhost", "127.0.0.1", "::1"]);

function isPrivateIpv4(host: string): boolean {
  const parts = host.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a = 0, b = 0] = parts;
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/** The host part of a Host header: no port, no brackets around an IPv6 address. */
function hostOf(value: string): string {
  const bracketed = /^\[([^\]]+)\]/.exec(value);
  return (bracketed ? bracketed[1]! : value.split(":")[0]!).toLowerCase();
}

const isLocalHost = (value: string): boolean => {
  const host = hostOf(value.trim());
  return LOCAL_NAMES.has(host) || isPrivateIpv4(host);
};

/** An address a client could only have from this machine or its private networks (loopback, Docker, home network). */
function isPrivateAddress(raw: string): boolean {
  const address = raw.trim().toLowerCase().replace(/^::ffff:/, "");
  if (address === "::1" || address === "127.0.0.1" || address.startsWith("127.")) return true;
  if (isPrivateIpv4(address)) return true;
  return address.startsWith("fe80:") || /^f[cd][0-9a-f]{2}:/.test(address);
}

const addressesAreLocal = (value: string | null): boolean => value === null || value.split(",").every(isPrivateAddress);

export function isLocalAiRequest(headers: HeaderReader): boolean {
  if (PROXY_ONLY_HEADERS.some((name) => headers.get(name) !== null)) return false;
  if (!addressesAreLocal(headers.get("x-forwarded-for")) || !addressesAreLocal(headers.get("x-real-ip"))) return false;
  const forwardedHost = headers.get("x-forwarded-host");
  if (forwardedHost !== null && !isLocalHost(forwardedHost)) return false;
  const host = headers.get("host")?.trim();
  return Boolean(host) && isLocalHost(host!);
}

export const AI_STATUS_PATH = "/api/ai/status";

/** The one request that skips the sign-in: reading the status, from this machine or a container, not through a proxy. */
export function isOpenAiStatusRequest(method: string, pathname: string, headers: HeaderReader): boolean {
  return method === "GET" && pathname === AI_STATUS_PATH && isLocalAiRequest(headers);
}
