"use client";
import { useEffect, useRef } from "react";
import { formatTokens, lamportsToSol } from "@/lib/format";
import { IconAlert } from "../Icons";

export interface DepositConsent {
  mint: string | null;
  /** shortfall to deposit from the public wallet */
  amount: bigint;
  /** total private payment that follows */
  paying: bigint;
  assetLabel: string;
}

export const fmtAsset = (mint: string | null, v: bigint, label: string) => (mint === null ? `${lamportsToSol(v, 9)} SOL` : `${formatTokens(v, 6)} ${label}`);

/** Explicit consent before a public -> private deposit (that leg is visible on-chain). */
export function DepositConsentDialog({ consent, onAnswer }: { consent: DepositConsent | null; onAnswer: (ok: boolean) => void }) {
  const confirmRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!consent) return;
    confirmRef.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onAnswer(false);
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [consent, onAnswer]);
  if (!consent) return null;
  return (
    <div className="fixed inset-0 z-[75] flex items-end justify-center bg-black/80 p-0 backdrop-blur-sm sm:items-center sm:p-4">
      <div role="dialog" aria-modal="true" aria-label="Deposit to private balance" className="qb-sheet w-full max-w-md rounded-b-none p-6 sm:rounded-3xl" data-testid="deposit-consent">
        <h2 className="text-sm font-semibold uppercase tracking-[0.14em]">Top up your private balance</h2>
        <p className="mt-3 text-sm text-ash-light">
          Your private balance can&apos;t cover this payment. Deposit <span className="font-mono text-fg">{fmtAsset(consent.mint, consent.amount, consent.assetLabel)}</span> from your
          public wallet first, then pay <span className="font-mono text-fg">{fmtAsset(consent.mint, consent.paying, consent.assetLabel)}</span> privately.
        </p>
        <p className="mt-3 flex items-start gap-2 rounded-2xl ring-2 ring-inset ring-fg/70 p-3 text-xs font-semibold" data-testid="deposit-public-note">
          <IconAlert className="mt-0.5 h-4 w-4 shrink-0" />
          This deposit is public on-chain; the payment after it is private.
        </p>
        <div className="mt-4 flex gap-2">
          <button type="button" className="btn-ghost flex-1" onClick={() => onAnswer(false)} data-testid="deposit-cancel">Cancel</button>
          <button type="button" ref={confirmRef} className="btn-primary flex-1" onClick={() => onAnswer(true)} data-testid="deposit-confirm">Deposit &amp; pay</button>
        </div>
      </div>
    </div>
  );
}
