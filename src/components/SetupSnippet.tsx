"use client";

import { useState } from "react";

export function SetupSnippet({
  snippet,
  label,
}: {
  snippet: string;
  label: string;
}) {
  const [status, setStatus] = useState("");

  async function copySnippet() {
    try {
      if (!navigator.clipboard?.writeText) {
        throw new Error("Clipboard API unavailable");
      }
      await navigator.clipboard.writeText(snippet);
      setStatus("Setup reference copied.");
    } catch {
      setStatus("Copy unavailable. Select the snippet text and copy it manually.");
    }
  }

  return (
    <details className="min-w-[240px] max-w-[360px]">
      <summary className="btn btn-sm w-fit cursor-pointer">Setup reference</summary>
      <div className="mt-2 flex flex-col items-start gap-2">
        <pre
          aria-label={`${label} setup reference`}
          className="sheet w-full max-h-56 overflow-auto whitespace-pre-wrap break-all p-2 mono text-[11px] leading-relaxed"
        >
          <code>{snippet}</code>
        </pre>
        <button type="button" className="btn btn-sm" onClick={copySnippet}>
          Copy setup
        </button>
        <span className="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {status}
        </span>
      </div>
    </details>
  );
}
