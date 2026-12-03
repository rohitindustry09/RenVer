"use client";

import { api } from "@/lib/client-api";
import { describeProgress } from "@/lib/ai-format";
import type { OllamaJob } from "@/lib/ollama-jobs";

const LOG_TAIL = 12;

interface Props {
  jobs: OllamaJob[];
  onChanged: () => void;
}

function barWidth(job: OllamaJob): string {
  if (job.status === "done") return "100%";
  return `${job.progress?.percent ?? 0}%`;
}

/** Installs and downloads: live progress, a cancel button, and the reason when one fails. Kept on the server, so a reload shows them again. */
export function AiJobs({ jobs, onChanged }: Props) {
  if (jobs.length === 0) return null;

  const cancel = async (id: string) => {
    await api("/api/ai/jobs", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) }).catch(() => undefined);
    onChanged();
  };

  return (
    <section className="card" aria-labelledby="ai-jobs-heading">
      <div className="card-head"><h2 className="h3" id="ai-jobs-heading">Downloads and installs</h2></div>
      <div className="card-pad stack-sm">
        {jobs.map((job) => (
          <div key={`${job.id}:${job.startedAt}`} className="stack-sm">
            <div className="status-line">
              <span className={`dot ${job.status === "running" ? "building pulse" : job.status === "done" ? "ok" : job.status === "failed" ? "fail" : "paused"}`} aria-hidden="true" />
              <div style={{ flex: 1 }}>
                <strong>{job.label}</strong>{" "}
                <span className="small muted">
                  {job.status === "running" ? describeProgress(job.progress) || "Working…" : job.status === "done" ? "Finished" : job.status === "cancelled" ? "Cancelled" : "Failed"}
                </span>
              </div>
              {job.status === "running" && <button type="button" className="btn sm" onClick={() => void cancel(job.id)}>Cancel</button>}
            </div>
            {job.status === "running" && job.kind === "pull" && (
              <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={job.progress?.percent ?? 0} style={{ height: 6, background: "var(--bg-active)", borderRadius: 3 }}>
                <div style={{ width: barWidth(job), height: "100%", background: "var(--success)", borderRadius: 3, transition: "width 300ms" }} />
              </div>
            )}
            {job.status === "failed" && job.error && <p className="notice error" role="alert">{job.error}</p>}
            {job.kind !== "pull" && job.lines.length > 0 && (
              <details open={job.status !== "done"}>
                <summary className="small muted">Output</summary>
                <pre className="mono small" style={{ overflowX: "auto", margin: 0 }}>{job.lines.slice(-LOG_TAIL).join("\n")}</pre>
              </details>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
