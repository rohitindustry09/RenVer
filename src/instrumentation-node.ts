/**
 * Node-only startup work. Kept in its own file so Next never tries to bundle it for the Edge runtime
 * (which cannot import node:child_process and friends).
 */
export async function startBackgroundWork(): Promise<void> {
  // A restore made with the command line (while the panel was off) leaves a note: pause everything before anything restarts.
  const { applyRestoredState } = await import("./lib/restore-state");
  const paused = await applyRestoredState().catch(() => null);
  if (paused) process.stdout.write(`[renver] restored backup: paused ${paused.projects} project(s) and ${paused.databases} database(s)\n`);

  const { pruneUploads } = await import("./lib/upload-cleanup");
  const removed = pruneUploads();
  if (removed > 0) process.stdout.write(`[renver] removed ${removed} old saved source(s)\n`);

  // Containers made by an earlier version share one Docker network. Give each app and database its own.
  void import("./lib/isolation").then(async ({ isolateNetworks }) => {
    const result = await isolateNetworks((line) => process.stdout.write(`[renver] ${line}
`)).catch(() => null);
    if (result && result.moved > 0) process.stdout.write(`[renver] isolated ${result.moved} container(s) on their own networks
`);
  });

  // The private AI address apps with Claude switched on use. It refuses everything without an app's own token.
  const { startAiGateway } = await import("./lib/ai-gateway-server");
  startAiGateway();

  const { startWatchdog } = await import("./lib/watchdog");
  // The watchdog's first pass re-syncs routes and restarts anything that died while the panel was down.
  startWatchdog();

  // Bring the Cloudflare tunnel back, if one is set up.
  void import("./lib/cloudflare-live").then(({ cloudflare }) =>
    cloudflare().resume().catch((error: unknown) => process.stdout.write(`[renver] cloudflare: ${error instanceof Error ? error.message : String(error)}\n`)),
  );

  const { listProjects } = await import("./lib/db");
  const hasRunningApps = listProjects().some((p) => p.status === "running" && p.hostPort !== null);
  if (!hasRunningApps) return;

  // Do not wait for the first watchdog pass: put the routes back straight away.
  const { syncProxy } = await import("./lib/deploy");
  void syncProxy((line) => process.stdout.write(`[renver] ${line}\n`));
}
