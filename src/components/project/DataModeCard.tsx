"use client";

import { useState } from "react";
import type { PublicProject } from "@/lib/api";
import { api } from "@/lib/client-api";
import { ConfirmDialog } from "../ConfirmDialog";

interface Props {
  project: PublicProject;
  onSaved: () => void;
}

/**
 * Chooses what a deploy does with the project's saved data: keep it, and replace only the code (the default), or start
 * clean every time (a full rebuild with empty saved folders).
 */
export function DataModeCard({ project, onSaved }: Props) {
  const keepData = project.config.keepData !== false;
  const saved = project.config.storage ?? [];
  const [isConfirming, setIsConfirming] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const choose = async (next: boolean) => {
    setIsBusy(true);
    setError(null);
    try {
      await api(`/api/projects/${project.id}/data-mode`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ keepData: next }),
      });
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save.");
    } finally {
      setIsBusy(false);
      setIsConfirming(false);
    }
  };

  return (
    <section className="card" aria-labelledby="data-mode-heading">
      {isConfirming && (
        <ConfirmDialog
          title="Start every deploy clean?"
          message={
            <>
              From the next deploy on, every deploy rebuilds this project from scratch and <strong>deletes the files in its saved folders</strong>,
              so the app starts with empty data each time. Nothing is deleted now. Databases made in RenVer are never touched.
            </>
          }
          confirmLabel="Use clean deploys"
          busyLabel="Saving…"
          tone="danger"
          isBusy={isBusy}
          onConfirm={() => void choose(false)}
          onCancel={() => setIsConfirming(false)}
        />
      )}
      <div className="card-head">
        <h2 className="h3" id="data-mode-heading">Data on deploy</h2>
        <p className="sub">What a new deploy does with the files your app saved.</p>
      </div>
      <div className="card-pad stack-sm">
        <div className="seg" role="group" aria-label="Data on deploy">
          <button type="button" aria-pressed={keepData} disabled={isBusy} onClick={() => void choose(true)}>Keep my data</button>
          <button type="button" aria-pressed={!keepData} disabled={isBusy} onClick={() => (keepData ? setIsConfirming(true) : undefined)}>Clean deploy</button>
        </div>
        {keepData ? (
          <>
            <p className="sub">
              Each deploy replaces only the code, from your latest commit. The files in the saved folders below stay as they are, and builds
              reuse what they can, so they are quicker.
            </p>
            {saved.length === 0 && (
              <p className="notice warn" role="status">
                No folder is saved yet, so files your app writes are still lost on every deploy. Add the folders it writes to under
                <strong> Saved folders</strong> below.
              </p>
            )}
          </>
        ) : (
          <p className="sub">
            Each deploy is a full, clean build: nothing from earlier builds is reused, and the saved folders start empty, so the app begins
            with no data every time. Use this for apps that should always start fresh.
          </p>
        )}
        {error && <p className="notice error" role="alert">{error}</p>}
      </div>
    </section>
  );
}
