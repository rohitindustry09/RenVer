"use client";

import { useState } from "react";
import { useFetch } from "@/hooks/useFetch";
import { api } from "@/lib/client-api";
import type { ClaudeOverview } from "@/lib/claude-live";

interface Props {
  /** The Ollama models installed now, for the fallback choice. */
  localModels: string[];
}

const REFRESH_MS = 5000;
const NONE = "";
const CLAUDE_CHOICES = [
  { value: NONE, label: "Claude Code's default" },
  { value: "opus", label: "Opus" },
  { value: "sonnet", label: "Sonnet" },
  { value: "haiku", label: "Haiku" },
];

const put = (body: unknown) => api("/api/ai/claude", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** Claude through the Claude Code CLI signed in on this computer, the model it falls back to, and a test button. */
export function ClaudeCard({ localModels }: Props) {
  const { data, error: loadError, reload } = useFetch<ClaudeOverview>("/api/ai/claude", REFRESH_MS);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reply, setReply] = useState<string | null>(null);

  const save = async (model: string | null, fallbackModel: string | null) => {
    setBusy("save");
    setError(null);
    try {
      await put({ model, fallbackModel });
      await reload();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save.");
    } finally {
      setBusy(null);
    }
  };

  const test = async () => {
    setBusy("test");
    setError(null);
    setReply(null);
    try {
      const result = await api<{ reply: string; ms: number }>("/api/ai/claude/test", { method: "POST" });
      setReply(`${result.reply} (${(result.ms / 1000).toFixed(1)} s)`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Claude Code did not answer.");
    } finally {
      setBusy(null);
      void reload();
    }
  };

  const fallbackChoices = data?.fallbackModel && !localModels.includes(data.fallbackModel) ? [...localModels, data.fallbackModel] : localModels;

  return (
    <section className="card" aria-labelledby="claude-card-heading">
      <div className="card-head"><h2 className="h3" id="claude-card-heading">Claude (Claude Code)</h2></div>
      <div className="card-pad stack-sm">
        {loadError && <p className="notice error" role="alert">{loadError}</p>}
        {data && (
          <>
            <div className="status-line">
              <span className={`dot ${data.installed ? "ok" : "missing"}`} aria-hidden="true" />
              <div>
                <strong>{data.installed ? `Claude Code ${data.version ?? ""} found` : "Claude Code is not installed"}</strong>
                <p className="small muted">
                  {data.installed
                    ? <>Uses the login of Claude Code on this computer (<span className="mono">{data.path}</span>). Sign in by running <span className="mono">claude</span> once in a terminal.</>
                    : <>Install it from claude.com/code, run <span className="mono">claude</span> once to sign in, then come back.</>}
                </p>
              </div>
            </div>
            <div className="status-line">
              <span className={`dot ${data.gateway.listening ? "ok" : "warn"}`} aria-hidden="true" />
              <span>
                {data.gateway.listening
                  ? <>Private AI address is on at <span className="mono">{data.gateway.address}</span>, for apps on this computer only.</>
                  : <>Private AI address is off: {data.gateway.error ?? "not started"}</>}
              </span>
            </div>
            <label className="field">
              <span className="label">Claude model</span>
              <select className="input" disabled={busy !== null} value={data.model ?? NONE} onChange={(e) => void save(e.target.value || null, data.fallbackModel)}>
                {CLAUDE_CHOICES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              </select>
            </label>
            <label className="field">
              <span className="label">When Claude Code fails, answer with</span>
              <select className="input" disabled={busy !== null} value={data.fallbackModel ?? NONE} onChange={(e) => void save(data.model, e.target.value || null)}>
                <option value={NONE}>Nothing (the app gets an error)</option>
                {fallbackChoices.map((name) => <option key={name} value={name}>{name} (local, stays on this computer)</option>)}
              </select>
            </label>
            <div className="row">
              <button type="button" className="btn" disabled={busy !== null || !data.installed} onClick={() => void test()}>
                {busy === "test" ? "Asking Claude..." : "Test Claude"}
              </button>
            </div>
            {reply && <p className="notice" role="status">Claude answered: {reply}</p>}
            <p className="small muted">
              Answered by Claude {data.counts.claude} · by the fallback {data.counts.fallback} · failed {data.counts.failed} since RenVer started.
              {" "}{data.appsUsingIt} app{data.appsUsingIt === 1 ? "" : "s"} use it.
            </p>
            <p className="small muted">
              Claude Code runs with no tools, no plugins and no settings files, so it can only answer with text.
              Each app has one conversation, which Claude Code keeps on this computer until the app starts a new one or Claude is switched off for it.
              RenVer itself never logs prompts or answers. Prompts sent to Claude are processed by Anthropic; only the local fallback model keeps everything on this computer.
            </p>
          </>
        )}
        {error && <p className="notice error" role="alert">{error}</p>}
      </div>
    </section>
  );
}
