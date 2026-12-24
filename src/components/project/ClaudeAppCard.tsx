"use client";

import Link from "next/link";
import { useState } from "react";
import { useFetch } from "@/hooks/useFetch";
import type { PublicProject } from "@/lib/api";
import { api } from "@/lib/client-api";

interface ProjectClaude {
  enabled: boolean;
  claudeInstalled: boolean;
  fallbackModel: string | null;
  gatewayListening: boolean;
}

interface Props {
  project: PublicProject;
  onSaved: () => void;
}

const REFRESH_MS = 10_000;

/** Switch Claude on for this app. It gets a private address and its own token on the next deploy. */
export function ClaudeAppCard({ project, onSaved }: Props) {
  const { data, error: loadError, reload } = useFetch<ProjectClaude>(`/api/projects/${project.id}/claude`, REFRESH_MS);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);

  const send = async (body: { enabled: boolean } | { reset: true }, done: string) => {
    setIsBusy(true);
    setError(null);
    setNote(null);
    try {
      await api(`/api/projects/${project.id}/claude`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      setNote(done);
      await reload();
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save.");
    } finally {
      setIsBusy(false);
    }
  };

  const handleToggle = (enabled: boolean) =>
    void send({ enabled }, enabled ? "Saved. Press Redeploy so the app gets its address and token." : "Switched off. The app's old token stopped working now, and its conversation was deleted.");
  const handleReset = () => void send({ reset: true }, "Started a new conversation. Claude no longer remembers this app's earlier requests.");

  const ready = Boolean(data && data.gatewayListening && (data.claudeInstalled || data.fallbackModel));

  return (
    <section className="card" aria-labelledby="claude-app-heading">
      <div className="card-head"><h2 className="h3" id="claude-app-heading">Claude</h2></div>
      <div className="card-pad stack-sm">
        {loadError && <p className="notice error" role="alert">{loadError}</p>}
        {data && (
          <>
            <div className="status-line">
              <span className={`dot ${ready ? "ok" : "warn"}`} aria-hidden="true" />
              <span>
                {!data.gatewayListening ? "The private AI address is not running." : data.claudeInstalled ? "Claude Code is ready on this computer." : "Claude Code is not installed on this computer."}{" "}
                <Link href="/ai">Local AI page</Link>
              </span>
            </div>
            <label className="status-line" style={{ alignItems: "center" }}>
              <input type="checkbox" checked={data.enabled} disabled={isBusy} onChange={(e) => handleToggle(e.target.checked)} />
              <span>Use Claude</span>
            </label>
            <p className="small muted">
              {data.enabled
                ? <>The app gets <span className="mono">RENVER_AI_URL</span>, its own <span className="mono">RENVER_AI_TOKEN</span> and <span className="mono">RENVER_AI_AVAILABLE=true</span>. It sends <span className="mono">POST /v1/ask</span> with <span className="mono">{"{ \"prompt\": \"...\" }"}</span>.</>
                : "When this is off the app gets none of these, and any old token is refused."}
            </p>
            {data.enabled && (
              <>
                <p className="small muted">
                  This app has one conversation with Claude, so Claude remembers its earlier requests. Everyone using the app shares it.
                  The app can start over with <span className="mono">POST /v1/reset</span>. Answers from the fallback model are not part of it.
                </p>
                <div>
                  <button type="button" className="btn sm" disabled={isBusy} onClick={handleReset}>Start a new conversation</button>
                </div>
              </>
            )}
          </>
        )}
        {error && <p className="notice error" role="alert">{error}</p>}
        {note && <p className="notice" role="status">{note}</p>}
      </div>
    </section>
  );
}
