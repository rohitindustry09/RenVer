"use client";

import { useEffect, useRef } from "react";
import { AiJobs } from "@/components/ai/AiJobs";
import { AiModels } from "@/components/ai/AiModels";
import { AiStatusCard } from "@/components/ai/AiStatusCard";
import { ClaudeCard } from "@/components/ai/ClaudeCard";
import { RowsSkeleton } from "@/components/Skeleton";
import { useFetch } from "@/hooks/useFetch";
import type { OllamaJob } from "@/lib/ollama-jobs";
import type { AiOverview } from "@/lib/ollama-live";

const OVERVIEW_MS = 5000;
const JOBS_MS = 1500;

export default function LocalAiPage() {
  const overview = useFetch<AiOverview>("/api/ai", OVERVIEW_MS);
  const jobs = useFetch<{ jobs: OllamaJob[] }>("/api/ai/jobs", JOBS_MS);
  const list = jobs.data?.jobs ?? [];
  const running = list.filter((job) => job.status === "running");

  // When a download or install ends, look at the machine again so the model list and status are current.
  const wasRunning = useRef(0);
  useEffect(() => {
    if (wasRunning.current > 0 && running.length < wasRunning.current) void overview.reload();
    wasRunning.current = running.length;
  }, [running.length, overview]);

  const refresh = () => {
    void overview.reload();
    void jobs.reload();
  };

  return (
    <>
      <div className="page-head">
        <div className="stack-sm">
          <h1 className="h1">Local AI</h1>
          <p className="sub">Optional. Let your apps use Claude through Claude Code on this computer, or run models locally with Ollama.</p>
        </div>
      </div>
      <div className="stack">
        {overview.error && <p className="notice error" role="alert">{overview.error}</p>}
        {!overview.data && !overview.error && <RowsSkeleton label="Loading Local AI" />}
        {overview.data && (
          <>
            <ClaudeCard localModels={overview.data.models.map((m) => m.name)} />
            <AiStatusCard overview={overview.data} isInstalling={running.some((j) => j.kind !== "pull")} onChanged={refresh} />
            <AiJobs jobs={list} onChanged={refresh} />
            <AiModels overview={overview.data} downloading={running.filter((j) => j.kind === "pull").map((j) => j.model ?? "")} onChanged={refresh} />
            <p className="small muted">
              Apps that switch on &quot;Use local AI&quot; on their Runtime tab get <span className="mono">OLLAMA_URL</span>, <span className="mono">OLLAMA_MODEL</span> and <span className="mono">OLLAMA_AVAILABLE</span> on their next deploy.
              Models are stored on this computer and are not part of RenVer backups; only your choices are.
            </p>
          </>
        )}
      </div>
    </>
  );
}
