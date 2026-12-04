"use client";

import { useState } from "react";
import { PUMP_URL, TOKEN_MINT } from "@/lib/env";

/** $qAGORAND contract address with copy + explorer links. */
export function ContractAddress({ className = "", compact = false }: { className?: string; compact?: boolean }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    navigator.clipboard?.writeText(TOKEN_MINT).then(() => {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }, () => undefined);
  };
  return (
    <div className={`flex flex-wrap items-center gap-2 ${className}`}>
      <button
        type="button"
        onClick={copy}
        aria-label="Copy $qAGORAND contract address"
        data-testid="contract-address"
        className="group inline-flex min-h-[44px] max-w-full cursor-pointer items-center gap-3 rounded-full border border-fg/[0.14] bg-black/40 px-4 font-mono text-xs text-ash-light backdrop-blur-sm transition-colors hover:border-fg/30 hover:text-fg sm:text-sm"
      >
        <span className="label shrink-0 text-ash">CA</span>
        <span className="truncate">{compact ? `${TOKEN_MINT.slice(0, 6)}…${TOKEN_MINT.slice(-6)}` : TOKEN_MINT}</span>
        <span className="shrink-0 text-[11px] uppercase tracking-[0.16em] text-ash group-hover:text-fg" aria-live="polite">
          {copied ? "Copied" : "Copy"}
        </span>
      </button>
      <a href={`https://solscan.io/token/${TOKEN_MINT}`} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-[44px] items-center rounded-full px-3 font-mono text-[11px] uppercase tracking-[0.16em] text-ash hover:text-fg">
        Solscan ↗
      </a>
      <a href={PUMP_URL} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-[44px] items-center rounded-full px-3 font-mono text-[11px] uppercase tracking-[0.16em] text-ash hover:text-fg">
        Pump.fun ↗
      </a>
    </div>
  );
}

/** small copy button for the top CA bar */
export function CopyCA() {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      aria-label="Copy contract address"
      onClick={() => navigator.clipboard?.writeText(TOKEN_MINT).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1600); }, () => undefined)}
      className="inline-flex min-h-[32px] shrink-0 cursor-pointer items-center rounded-full border border-fg/[0.14] px-3 text-[10px] uppercase tracking-[0.16em] text-ash transition-colors hover:border-fg/30 hover:text-fg"
      aria-live="polite"
    >
      {copied ? "Copied" : "Copy"}
    </button>
  );
}
