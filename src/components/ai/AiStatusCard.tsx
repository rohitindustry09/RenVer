"use client";

import { useState } from "react";
import { api } from "@/lib/client-api";
import type { AiOverview } from "@/lib/ollama-live";

interface Props {
  overview: AiOverview;
  isInstalling: boolean;
  onChanged: () => void;
}

const post = (url: string, body: unknown) => api(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** Is Ollama installed and running, with the buttons to install, repair, start and stop it. */
export function AiStatusCard({ overview, isInstalling, onChanged }: Props) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const act = async (name: string, url: string, body: unknown) => {
    setBusy(name);
    setError(null);
    try {
      await post(url, body);
    } catch (e) {
      setError(e instanceof Error ? e.message : "That did not work.");
    } finally {
      setBusy(null);
      onChanged();
    }
  };

  return (
    <section className="card" aria-labelledby="ai-status-heading">
      <div className="card-head"><h2 className="h3" id="ai-status-heading">Ollama</h2></div>
      <div className="card-pad stack-sm">
        <div className="status-line">
          <span className={`dot ${overview.installed ? "ok" : "missing"}`} aria-hidden="true" />
          <div>
            <strong>{overview.installed ? `Installed, version ${overview.version}` : "Not installed"}</strong>
            {overview.command && <div className="small mono muted" style={{ overflowWrap: "anywhere" }}>{overview.command}</div>}
          </div>
        </div>
        {overview.installed && (
          <div className="status-line">
            <span className={`dot ${overview.running ? "ok" : "paused"}`} aria-hidden="true" />
            <strong>{overview.running ? "Server running" : "Server stopped"}</strong>
          </div>
        )}
        {overview.needsRepair && (
          <p className="notice warn" role="status">Ollama is installed but its model runner is missing (an unpack that did not finish). Press Repair.</p>
        )}
        {!overview.installed && (
          <p className="small muted">
            Ollama runs AI models on this computer, free and private. It is optional: nothing else in RenVer needs it. By hand: <span className="mono">{overview.manual.command}</span>, or download it from{" "}
            <a href={overview.manual.downloadUrl} target="_blank" rel="noreferrer">ollama.com/download</a>.
          </p>
        )}
        <p className="small muted">
          Memory free now: {(overview.freeMemoryMb / 1024).toFixed(1)} GB of {(overview.totalMemoryMb / 1024).toFixed(1)} GB
          {overview.freeDiskGb !== null && ` · Disk free: ${overview.freeDiskGb} GB`}
        </p>
        {error && <p className="notice error" role="alert">{error}</p>}
      </div>
      <div className="card-foot" style={{ justifyContent: "flex-end", gap: 8 }}>
        {!overview.installed && (
          <button type="button" className="btn primary" disabled={isInstalling || busy !== null} onClick={() => void act("install", "/api/ai/install", { kind: "install" })}>
            {isInstalling ? "Installing…" : "Install Ollama"}
          </button>
        )}
        {overview.needsRepair && (
          <button type="button" className="btn" disabled={isInstalling || busy !== null} onClick={() => void act("repair", "/api/ai/install", { kind: "repair" })}>Repair</button>
        )}
        {overview.installed && !overview.running && (
          <button type="button" className="btn primary" disabled={busy !== null} onClick={() => void act("start", "/api/ai/server", { action: "start" })}>
            {busy === "start" ? "Starting…" : "Start server"}
          </button>
        )}
        {overview.installed && overview.running && (
          <button type="button" className="btn" disabled={busy !== null} onClick={() => void act("stop", "/api/ai/server", { action: "stop" })}>
            {busy === "stop" ? "Stopping…" : "Stop server"}
          </button>
        )}
      </div>
    </section>
  );
}
