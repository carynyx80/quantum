"use client";
import { AUDITED } from "@/lib/env";
import { useConfig } from "./ConfigProvider";
import { AccountLink } from "./ui";

/** Company wallet address with a Solscan link (or an honest placeholder). */
export function CompanyWalletLink() {
  const { config } = useConfig();
  if (config?.companyWallet) return <AccountLink addr={config.companyWallet} />;
  return <span className="font-mono text-ash">{config ? "not configured" : "…"}</span>;
}

export function UnauditedPill() {
  const { config } = useConfig();
  if (AUDITED || config?.audited) return null;
  return (
    <span className="inline-flex h-5 items-center whitespace-nowrap rounded-full border border-fg/20 px-2 text-[9px] font-semibold uppercase tracking-[0.12em] text-ash-light" data-testid="custody-beta">
      Beta, unaudited
    </span>
  );
}

/**
 * Honest custodial disclosure: QUBIT runs off-chain; the company wallet holds funds/tokens; time locks and
 * batch rules are enforced by the QUBIT service, not an on-chain program.
 */
export function CustodialNotice({ topic = "general", className = "" }: { topic?: "general" | "trade" | "batch" | "vault" | "launch"; className?: string }) {
  const rule =
    topic === "vault"
      ? "The vault time lock and WOTS check are enforced by the QUBIT service, not an on-chain program."
      : topic === "batch"
        ? "Batch rules (caps, window, one clearing price) are enforced by the QUBIT service, not an on-chain program."
        : topic === "trade"
          ? "Curve fills and slippage limits are enforced by the QUBIT service; if a fill misses your limit, your payment is refunded."
          : "Vault time locks and batch rules are enforced by the QUBIT service, not an on-chain program.";
  return (
    <div className={`rounded-xl border border-dashed border-fg/15 p-3 text-[11px] leading-relaxed text-ash ${className}`} data-testid="custodial-notice">
      <div className="mb-1 flex items-center gap-2">
        <span className="font-semibold uppercase tracking-[0.12em] text-ash-light">Custodial · off-chain</span>
        <UnauditedPill />
      </div>
      <p>
        QUBIT runs off-chain. {topic === "launch" ? "Your payment, the mint and the token supply" : "Funds and tokens"} are held by the company wallet <CompanyWalletLink />. {rule}
      </p>
    </div>
  );
}
