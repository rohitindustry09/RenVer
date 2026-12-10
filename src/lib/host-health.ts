import { execFile } from "node:child_process";
import os from "node:os";
import { promisify } from "node:util";

const run = promisify(execFile);
const BYTES_PER_MB = 1024 * 1024;
const REG_TIMEOUT_MS = 4000;
const CACHE_MS = 60_000;

/** The registry keys Windows creates when an update waits for a restart. */
const REBOOT_KEYS = [
  "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending",
  "HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update\\RebootRequired",
];

const cache = globalThis as typeof globalThis & { __renverReboot?: { at: number; pending: boolean } };

async function keyExists(key: string): Promise<boolean> {
  try {
    await run("reg", ["query", key], { timeout: REG_TIMEOUT_MS, windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

/** Whether Windows is waiting for a restart. Other systems report false. Checked at most once a minute. */
async function isRebootPending(): Promise<boolean> {
  if (process.platform !== "win32") return false;
  const cached = cache.__renverReboot;
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.pending;
  const pending = (await Promise.all(REBOOT_KEYS.map(keyExists))).some(Boolean);
  cache.__renverReboot = { at: Date.now(), pending };
  return pending;
}

export async function collectHostHealth(): Promise<{ freeMB: number; totalMB: number; rebootPending: boolean }> {
  return {
    freeMB: Math.round(os.freemem() / BYTES_PER_MB),
    totalMB: Math.round(os.totalmem() / BYTES_PER_MB),
    rebootPending: await isRebootPending(),
  };
}
