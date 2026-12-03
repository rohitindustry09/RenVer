"use client";

import { useState } from "react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { api } from "@/lib/client-api";
import { formatBytes } from "@/lib/format";
import type { AiOverview } from "@/lib/ollama-live";

interface Props {
  overview: AiOverview;
  /** Names of the models being downloaded right now. */
  downloading: string[];
  onChanged: () => void;
}

const send = (url: string, method: string, body: unknown) =>
  api<Record<string, unknown>>(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

const FIT_BADGE: Record<string, string> = { fits: "badge ok", tight: "badge warn", "too-big": "badge error" };
const FIT_LABEL: Record<string, string> = { fits: "Fits", tight: "Tight", "too-big": "Too big" };

/** Installed models (set default, test, delete) and a short list of suggestions to download, small ones first. */
export function AiModels({ overview, downloading, onChanged }: Props) {
  const [custom, setCustom] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [tested, setTested] = useState<{ model: string; text: string; ok: boolean } | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<string | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "That did not work.");
    }
    onChanged();
  };

  const test = async (model: string) => {
    setTesting(model);
    setTested(null);
    try {
      const result = (await send("/api/ai/test", "POST", { model })) as { reply: string; ms: number };
      setTested({ model, ok: true, text: `"${result.reply}" in ${(result.ms / 1000).toFixed(1)} s` });
    } catch (e) {
      setTested({ model, ok: false, text: e instanceof Error ? e.message : "The test failed." });
    } finally {
      setTesting(null);
    }
  };

  const remove = async () => {
    if (!toDelete) return;
    setIsDeleting(true);
    await run(() => send("/api/ai/models", "DELETE", { name: toDelete }));
    setIsDeleting(false);
    setToDelete(null);
  };

  const canDownload = overview.installed && overview.running;
  const download = (name: string) => run(() => send("/api/ai/models", "POST", { name }));

  return (
    <>
      <section className="card" aria-labelledby="ai-models-heading">
        <div className="card-head"><h2 className="h3" id="ai-models-heading">Installed models</h2></div>
        <div className="card-pad stack-sm">
          {overview.models.length === 0 && <p className="small muted">{canDownload ? "No models yet. Download a small one below." : "Start Ollama to see and download models."}</p>}
          {overview.models.map((model) => (
            <div key={model.name} className="stack-sm">
              <div className="status-line">
                <div style={{ flex: 1 }}>
                  <strong className="mono">{model.name}</strong>{" "}
                  {overview.defaultModel === model.name && <span className="badge solid">Default</span>}{" "}
                  {model.fit && <span className={FIT_BADGE[model.fit]}>{FIT_LABEL[model.fit]}</span>}
                  <div className="small muted">
                    {formatBytes(model.sizeBytes)} on disk{model.ramMb !== null && ` · needs about ${(model.ramMb / 1024).toFixed(1)} GB of memory`}
                  </div>
                  {model.fit && model.fit !== "fits" && <div className="small" style={{ color: "var(--warning)" }}>{model.fitMessage}</div>}
                </div>
                <div className="toolbar">
                  {overview.defaultModel !== model.name && (
                    <button type="button" className="btn sm" onClick={() => void run(() => send("/api/ai/default", "PUT", { model: model.name }))}>Make default</button>
                  )}
                  <button type="button" className="btn sm" disabled={testing !== null || !overview.running} onClick={() => void test(model.name)}>
                    {testing === model.name ? "Testing…" : "Test"}
                  </button>
                  <button type="button" className="btn sm danger" onClick={() => setToDelete(model.name)}>Delete</button>
                </div>
              </div>
              {tested?.model === model.name && <p className={`notice${tested.ok ? "" : " error"}`} role="status">{tested.text}</p>}
            </div>
          ))}
          {error && <p className="notice error" role="alert">{error}</p>}
        </div>
      </section>

      <section className="card" aria-labelledby="ai-suggest-heading">
        <div className="card-head"><h2 className="h3" id="ai-suggest-heading">Download a model</h2></div>
        <div className="card-pad stack-sm">
          <p className="small muted">Start small: a computer without a graphics card runs small models comfortably. Bigger ones are slower and need more free memory.</p>
          {overview.suggestions.map((model) => (
            <div key={model.name} className="status-line">
              <div style={{ flex: 1 }}>
                <strong>{model.label}</strong> <span className="mono small muted">{model.name}</span>{" "}
                <span className={FIT_BADGE[model.fit]}>{FIT_LABEL[model.fit]}</span>
                <div className="small muted">{model.note} About {(model.diskMb / 1024).toFixed(1)} GB to download, {(model.ramMb / 1024).toFixed(1)} GB of memory to run.</div>
                {model.fit !== "fits" && <div className="small" style={{ color: "var(--warning)" }}>{model.fitMessage}</div>}
              </div>
              <button type="button" className="btn sm" disabled={!canDownload || model.installed || downloading.includes(model.name)} onClick={() => void download(model.name)}>
                {model.installed ? "Installed" : downloading.includes(model.name) ? "Downloading…" : "Download"}
              </button>
            </div>
          ))}
          <form
            className="toolbar"
            onSubmit={(e) => {
              e.preventDefault();
              if (custom.trim()) void download(custom.trim()).then(() => setCustom(""));
            }}
          >
            <input className="input mono" style={{ flex: 1 }} value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="Another model, e.g. phi3:mini" aria-label="Model name" autoComplete="off" spellCheck={false} />
            <button type="submit" className="btn" disabled={!canDownload || !custom.trim()}>Download</button>
          </form>
        </div>
      </section>

      {toDelete && (
        <ConfirmDialog
          title={`Delete ${toDelete}?`}
          message="The model is removed from this computer. Apps that use it stop getting answers until you download it again."
          confirmLabel="Delete model"
          busyLabel="Deleting…"
          tone="danger"
          isBusy={isDeleting}
          onConfirm={() => void remove()}
          onCancel={() => setToDelete(null)}
        />
      )}
    </>
  );
}
