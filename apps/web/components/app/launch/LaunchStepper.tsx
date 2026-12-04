"use client";
import type { LaunchStep, LaunchStepId } from "@qubit/shared";
import { IconAlert, IconCheck } from "../Icons";
import { TxLink } from "../ui";

export const STEP_ORDER: LaunchStepId[] = ["upload", "create_mint", "init_curve", "init_vault", "dev_buy", "finalize"];
export const STEP_LABEL: Record<LaunchStepId, string> = {
  upload: "Upload image + metadata",
  create_mint: "Create mint",
  init_curve: "Initialize bonding curve",
  init_vault: "Seal quantum vault",
  dev_buy: "Dev buy",
  finalize: "Finalize",
};

export function LaunchStepper({ steps, simulated, onRetry, retrying }: { steps: LaunchStep[]; simulated: boolean; onRetry: (id: LaunchStepId) => void; retrying: boolean }) {
  return (
    <ol className="space-y-2" data-testid="launch-stepper">
      {steps.map((s, i) => (
        <li key={s.id} data-testid={`step-${s.id}`} data-status={s.status} className={`flex items-start gap-3 rounded-xl p-3 ${s.status === "error" ? "border-2 border-fg" : "border border-fg/10"}`}>
          <span
            className={`grid h-7 w-7 shrink-0 place-items-center rounded-full font-mono text-xs ${
              s.status === "done" ? "bg-fg text-black" : s.status === "running" ? "border-2 border-fg qb-superpose" : s.status === "error" ? "border-2 border-fg" : "border border-fg/20 text-ash"
            }`}
          >
            {s.status === "done" ? <IconCheck className="h-3.5 w-3.5" /> : s.status === "error" ? <IconAlert className="h-3.5 w-3.5" /> : i + 1}
          </span>
          <div className="min-w-0 flex-1">
            <p className={`text-sm ${s.status === "idle" ? "text-ash" : "font-medium"}`}>{STEP_LABEL[s.id]}</p>
            {s.status === "running" && <p className="text-xs text-ash">Working…</p>}
            {s.signature && <p className="mt-0.5 text-xs"><TxLink sig={s.signature} simulated={simulated} /></p>}
            {s.status === "error" && <p className="mt-0.5 break-words text-xs font-semibold">{s.error ?? "Step failed"}</p>}
          </div>
          {s.status === "error" && (
            <button className="btn-ghost min-h-[40px] px-3 text-xs" onClick={() => onRetry(s.id)} disabled={retrying} data-testid={`retry-${s.id}`}>
              Retry
            </button>
          )}
        </li>
      ))}
    </ol>
  );
}
