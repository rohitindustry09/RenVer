"use client";

import Link from "next/link";
import { useFetch } from "@/hooks/useFetch";
import { missingRequirements, useSystem } from "@/hooks/useSystem";
import type { Alert } from "@/lib/alerts";

const ALERTS_REFRESH_MS = 30_000;

/** Header badges: a link to Setup when a required tool is missing, and one for problems that need attention. */
export function TopBarStatus() {
  const { data } = useSystem();
  const { data: alerts } = useFetch<Alert[]>("/api/alerts", ALERTS_REFRESH_MS);
  const missing = missingRequirements(data);
  const problems = (alerts ?? []).filter((a) => a.severity !== "info");
  const hasError = problems.some((a) => a.severity === "error");
  return (
    <>
      {problems.length > 0 && (
        <Link href="/" className={`badge ${hasError ? "error" : "warn"}`} title={problems.map((a) => a.title).join("\n")}>
          <span className={`dot ${hasError ? "fail" : "warn"}`} /> {problems.length} {problems.length === 1 ? "alert" : "alerts"}
        </Link>
      )}
      {missing.length > 0 && (
        <Link href="/setup" className="badge warn" title={missing.map((c) => c.label).join(", ")}>
          <span className="dot warn" /> Setup incomplete
        </Link>
      )}
    </>
  );
}
