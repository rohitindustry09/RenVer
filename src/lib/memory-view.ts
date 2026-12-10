/** How the machine's real memory use divides: what apps and databases hold, and everything else (system, other programs). */
export function memoryBreakdown(input: { serverUsedMB: number; appsMB: number; databasesMB: number }): { appsMB: number; databasesMB: number; otherMB: number } {
  const { appsMB, databasesMB } = input;
  return { appsMB, databasesMB, otherMB: Math.max(0, Math.round(input.serverUsedMB - appsMB - databasesMB)) };
}
