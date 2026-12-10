import { computeAlerts, type Alert, type AlertInput } from "./alerts";
import { listBackups } from "./backup";
import { config } from "./config";
import { listDatabaseRecords, listDomains, listProjects } from "./db";
import { ollamaClient } from "./ollama-live";
import { collectHostHealth } from "./host-health";
import { collectLiveUsage } from "./live-usage";
import { adminPassword, adminUsername } from "./login";
import { secretWarnings, type SecretWarning } from "./secret-checks";
import { collectUsage } from "./usage";

/** Weak or reused secrets in this server's settings. Only the warnings leave this function, never the secrets. */
export function currentSecretWarnings(): SecretWarning[] {
  return secretWarnings({
    password: adminPassword(),
    passphrase: process.env.RENVER_BACKUP_PASSPHRASE || undefined,
    username: adminUsername(),
  });
}

/** Memory of each running app against its limit. Docker being slow or down must not stop the other alerts. */
async function appMemoryNow(): Promise<NonNullable<AlertInput["appMemory"]>> {
  try {
    const live = await collectLiveUsage();
    return listProjects().flatMap((p) => {
      const memory = live.projects[p.id]?.memory;
      return p.status === "running" && memory ? [{ id: p.id, name: p.name, usedMB: memory.usedMB, limitMB: memory.limitMB }] : [];
    });
  } catch {
    return [];
  }
}

/** The alerts for right now, worked out from what RenVer currently knows. */
export async function collectAlerts(): Promise<Alert[]> {
  const usage = collectUsage();
  const newestBackup = listBackups(config.dataDir)[0];
  const aiProjects = listProjects().filter((p) => p.config.ollama?.enabled);
  // Only asks Ollama when some app depends on it, so the alerts stay quick for everyone else.
  const aiProjectsWithoutOllama = aiProjects.length > 0 && !(await ollamaClient.version()).running ? aiProjects.map((p) => p.name) : [];
  return computeAlerts({
    now: new Date(),
    projects: listProjects().map((p) => ({ id: p.id, name: p.name, status: p.status })),
    databases: listDatabaseRecords().map((d) => ({ id: d.id, name: d.name, status: d.status, error: d.error })),
    domains: listDomains().map((d) => ({ name: d.name, status: d.status })),
    memory: usage.memory,
    disk: usage.disk,
    lastBackupAt: newestBackup?.createdAt ?? null,
    secretWarnings: currentSecretWarnings(),
    aiProjectsWithoutOllama,
    host: await collectHostHealth(),
    appMemory: await appMemoryNow(),
  });
}
