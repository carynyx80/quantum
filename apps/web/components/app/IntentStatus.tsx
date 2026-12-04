"use client";
import type { IntentFlowState } from "@/lib/useIntent";
import { IconAlert } from "./Icons";
import { TxLink } from "./ui";

const STEPS = ["Awaiting private payment", "Verifying on-chain (finalized)", "Settled"] as const;

/** Visible status line for one intent: Awaiting private payment → Verifying on-chain (finalized) → Settled (or Refunded / Failed / Expired). */
export function IntentStatusLine({ state, onResume, canResume, testId = "intent-status" }: { state: IntentFlowState; onResume?: () => void; canResume?: boolean; testId?: string }) {
  const { stage, intent, simulated, paymentSig, progress, error } = state;
  if (stage === "idle") return null;
  const status = intent?.status ?? null;

  let active = -1;
  if (stage === "signing") active = 0;
  else if (status === "verifying" || (stage === "verifying" && status !== "settled")) active = 1;
  else if (status === "awaiting_payment") active = paymentSig ? 1 : 0;
  if (status === "settled") active = 2;

  const terminalBad = status === "refunded" || status === "failed" || status === "expired";
  const reason = intent?.error ?? (status === "expired" ? "payment window closed" : status === "refunded" ? "payment returned" : "settlement failed");
  const settlement = intent?.settlementSignatures ?? [];
  const pay = paymentSig ?? intent?.paymentSignature ?? null;

  return (
    <div className="rounded-xl border border-fg/10 p-3 text-xs" data-testid={testId} data-status={status ?? stage} aria-live="polite">
      {stage === "creating" ? (
        <p className="text-ash">Preparing order…</p>
      ) : simulated && status === "settled" ? (
        <p className="font-semibold">Settled <span className="font-normal text-ash">(paper · simulated)</span></p>
      ) : terminalBad ? (
        <p className="flex items-center gap-2 font-semibold" role="alert">
          <IconAlert className="h-3.5 w-3.5" />
          {status === "refunded" ? "Refunded" : status === "expired" ? "Expired" : "Failed"}: {reason}
        </p>
      ) : (
        <p className="flex flex-wrap items-center gap-x-1.5 gap-y-1">
          {STEPS.map((label, i) => (
            <span key={label} className="inline-flex items-center gap-1.5">
              {i > 0 && <span className="text-ash" aria-hidden>→</span>}
              <span className={i === active ? "font-semibold text-fg" : i < active ? "text-ash-light" : "text-ash"} aria-current={i === active ? "step" : undefined}>
                {label}
                {i === active && i < 2 && stage !== "error" ? "…" : ""}
              </span>
            </span>
          ))}
        </p>
      )}
      {stage === "signing" && <p className="mt-1 text-ash" data-testid="intent-progress">{progress ?? "Approve the payment in your wallet."}</p>}
      {(pay || settlement.length > 0) && (
        <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-ash">
          {pay && (
            <span>Private payment <TxLink sig={pay} simulated={simulated} /></span>
          )}
          {settlement.map((s, i) => (
            <span key={s}>Settlement{settlement.length > 1 ? ` ${i + 1}` : ""} <TxLink sig={s} simulated={simulated} /></span>
          ))}
        </div>
      )}
      {stage === "error" && error && (
        <p className="mt-2 flex items-start gap-2 font-semibold" role="alert">
          <IconAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 break-words">{error}</span>
          {canResume && onResume && (
            <button type="button" className="btn-ghost ml-auto min-h-[32px] shrink-0 px-3 text-xs" onClick={onResume} data-testid="intent-resume">Check again</button>
          )}
        </p>
      )}
    </div>
  );
}
