"use client";

import { useState } from "react";
import { api } from "@/lib/client-api";
import type { ProvidedVariable } from "@/lib/provided-env";
import { ConfirmDelete } from "../ConfirmDelete";

interface Props {
  projectId: string;
  /** Names only: values are never sent to the browser. */
  keys: string[];
  /** Added by RenVer on every deploy (names only); shown read-only. */
  provided?: ProvidedVariable[];
  disabled: boolean;
  /** Called after any change, with a message to show. */
  onChanged: (message: string) => void;
  onError: (message: string) => void;
}

/** The variables already set on a project. Change one value or remove one without touching the others. */
export function EnvVarList({ projectId, keys, provided = [], disabled, onChanged, onError }: Props) {
  const [editing, setEditing] = useState<string | null>(null);
  const [value, setValue] = useState("");
  const [removing, setRemoving] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  const patch = async (body: { set?: Record<string, string>; remove?: string[] }, done: string) => {
    setIsBusy(true);
    try {
      await api(`/api/projects/${projectId}/env`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      onChanged(done);
      setEditing(null);
      setValue("");
    } catch (e) {
      onError(e instanceof Error ? e.message : "Could not save.");
    } finally {
      setIsBusy(false);
      setRemoving(null);
    }
  };

  return (
    <>
      {keys.length === 0 && <p className="sub">No variables are set yet.</p>}
      {removing && (
        <ConfirmDelete
          title="Remove variable"
          phrase={removing}
          message="The app stops getting this value after its next deploy."
          actionLabel="Remove variable"
          busyLabel="Removing…"
          isBusy={isBusy}
          onConfirm={() => void patch({ remove: [removing] }, `Removed ${removing}. Redeploy to apply it.`)}
          onCancel={() => setRemoving(null)}
        />
      )}
      {keys.length > 0 && <ul className="rows" aria-label="Variables that are set">
        {keys.map((key) => (
          <li className="row" key={key} style={{ padding: "10px 0" }}>
            <div className="row-main">
              <div className="row-title mono">{key}</div>
              {editing === key ? (
                <form
                  className="toolbar"
                  style={{ marginTop: 8 }}
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (value) void patch({ set: { [key]: value } }, `Updated ${key}. Redeploy to apply it.`);
                  }}
                >
                  <input
                    className="input mono grow"
                    type="password"
                    autoFocus
                    autoComplete="new-password"
                    placeholder="New value"
                    aria-label={`New value for ${key}`}
                    value={value}
                    onChange={(e) => setValue(e.target.value)}
                  />
                  <button type="submit" className="btn sm primary" disabled={!value || isBusy}>{isBusy ? "Saving…" : "Update"}</button>
                  <button type="button" className="btn sm" onClick={() => { setEditing(null); setValue(""); }}>Cancel</button>
                </form>
              ) : (
                <div className="row-desc mono">{"•".repeat(12)}</div>
              )}
            </div>
            {editing !== key && (
              <div className="row-end">
                <button type="button" className="btn sm" disabled={disabled || isBusy} onClick={() => { setEditing(key); setValue(""); }}>Change</button>
                <button type="button" className="btn sm danger" disabled={disabled || isBusy} onClick={() => setRemoving(key)}>Remove</button>
              </div>
            )}
          </li>
        ))}
      </ul>}
      <ProvidedList provided={provided} />
    </>
  );
}

/** What RenVer adds on every deploy. Read-only: switch it off on the Runtime tab instead. */
function ProvidedList({ provided }: { provided: ProvidedVariable[] }) {
  if (provided.length === 0) return null;
  return (
    <div className="stack-sm">
      <span className="label" style={{ fontWeight: 500 }}>Added by RenVer on every deploy</span>
      <ul className="rows" aria-label="Variables RenVer adds on every deploy">
        {provided.map((variable) => (
          <li className="row" key={variable.name} style={{ padding: "10px 0" }}>
            <div className="row-main">
              <div className="row-title mono">{variable.name}</div>
              <div className="row-desc">
                {variable.note}
                {variable.replacesYours && <> Your own {variable.name} above is not used: RenVer&apos;s value replaces it.</>}
              </div>
            </div>
            <div className="row-end"><span className="badge">{variable.source}</span></div>
          </li>
        ))}
      </ul>
      <p className="small muted">Read-only. Turn these on or off on the Runtime tab, then redeploy.</p>
    </div>
  );
}
