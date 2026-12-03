"use client";

import Link from "next/link";
import { useState } from "react";
import { useFetch } from "@/hooks/useFetch";
import type { PublicProject } from "@/lib/api";
import { api } from "@/lib/client-api";

interface ProjectAi {
  enabled: boolean;
  model: string | null;
  defaultModel: string | null;
  installed: boolean;
  running: boolean;
  models: string[];
}

interface Props {
  project: PublicProject;
  onSaved: () => void;
}

const REFRESH_MS = 5000;
const FOLLOW_DEFAULT = "";

/** Switch local AI (Ollama) on for this app and choose its model. The settings reach the app on its next deploy. */
export function AiCard({ project, onSaved }: Props) {
  const { data, error: loadError, reload } = useFetch<ProjectAi>(`/api/projects/${project.id}/ai`, REFRESH_MS);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const save = async (enabled: boolean, model: string | null) => {
    setIsBusy(true);
    setError(null);
    setNote(null);
    try {
      await api(`/api/projects/${project.id}/ai`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ enabled, model }) });
      setNote("Saved. It takes effect on the next deploy: press Redeploy.");
      await reload();
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save.");
    } finally {
      setIsBusy(false);
    }
  };

  const ready = Boolean(data?.installed && data.running);
  const effective = data ? (data.model ?? data.defaultModel) : null;

  return (
    <section className="card" aria-labelledby="ai-card-heading">
      <div className="card-head"><h2 className="h3" id="ai-card-heading">Local AI (Ollama)</h2></div>
      <div className="card-pad stack-sm">
        {loadError && <p className="notice error" role="alert">{loadError}</p>}
        {data && (
          <>
            <div className="status-line">
              <span className={`dot ${ready ? "ok" : "warn"}`} aria-hidden="true" />
              <span>
                {!data.installed ? "Ollama is not installed." : data.running ? "Ollama is running and reachable now." : "Ollama is installed but not running."}{" "}
                <Link href="/ai">Local AI page</Link>
              </span>
            </div>
            <label className="status-line" style={{ alignItems: "center" }}>
              <input type="checkbox" checked={data.enabled} disabled={isBusy || (!ready && !data.enabled)} onChange={(e) => void save(e.target.checked, data.model)} />
              <span>Use local AI (Ollama)</span>
            </label>
            {data.enabled && !ready && <p className="notice warn" role="status">This app uses local AI, but Ollama is not reachable right now, so it cannot get answers.</p>}
            <label className="field">
              <span className="label">Model for this app</span>
              <select className="input" disabled={isBusy || !data.enabled} value={data.model ?? FOLLOW_DEFAULT} onChange={(e) => void save(true, e.target.value || null)}>
                <option value={FOLLOW_DEFAULT}>Follow the default{data.defaultModel ? ` (${data.defaultModel})` : " (none chosen yet)"}</option>
                {data.models.map((name) => <option key={name} value={name}>{name}</option>)}
              </select>
            </label>
            <p className="small muted">
              {data.enabled && effective
                ? <>On the next deploy the app gets <span className="mono">OLLAMA_URL</span>, <span className="mono">OLLAMA_MODEL={effective}</span> and <span className="mono">OLLAMA_AVAILABLE=true</span>.</>
                : "When this is off, or Ollama is not installed, the app gets none of these variables."}
            </p>
          </>
        )}
        {error && <p className="notice error" role="alert">{error}</p>}
        {note && <p className="notice" role="status">{note}</p>}
      </div>
    </section>
  );
}
