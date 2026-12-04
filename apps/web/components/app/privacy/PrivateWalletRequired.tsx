"use client";
import { IconAlert, IconLock } from "../Icons";
import { useSession } from "../SessionProvider";
import { usePrivateWallet } from "./PrivateWalletProvider";

const STATUS_TEXT: Record<string, string> = {
  deriving: "Deriving keys…",
  checking: "Checking registration…",
  registering: "Registering…",
};

/** Enable button + status. Used by the gate and the Portfolio card. */
export function EnablePrivateWalletButton({ className = "" }: { className?: string }) {
  const pw = usePrivateWallet();
  const working = pw.status === "deriving" || pw.status === "checking" || pw.status === "registering";
  return (
    <button type="button" className={`btn-primary ${className}`} onClick={() => void pw.enable()} disabled={working || !!pw.unavailableReason} data-testid="enable-private-wallet">
      <IconLock className="h-4 w-4" />
      {working ? STATUS_TEXT[pw.status] : "Enable private wallet"}
    </button>
  );
}

/**
 * Every AGORAND payment is private (Helius Privacy Rings) and required: renders nothing once the private wallet is
 * ready; otherwise explains why the action is blocked and offers the one-click enable.
 */
export function PrivateWalletRequired({ action, className = "" }: { action: string; className?: string }) {
  const pw = usePrivateWallet();
  const { session } = useSession();
  if (!session || pw.ready) {
    if (pw.ready && pw.unavailableReason) {
      return (
        <p className={`flex items-start gap-2 rounded-2xl ring-2 ring-inset ring-fg/70 p-3 text-xs font-semibold ${className}`} role="alert" data-testid="privacy-unavailable">
          <IconAlert className="mt-0.5 h-4 w-4 shrink-0" /> Private payments unavailable: {pw.unavailableReason}
        </p>
      );
    }
    return null;
  }
  return (
    <div className={`rounded-2xl bg-fg/[0.03] p-3 text-xs ${className}`} data-testid="private-wallet-required">
      <p className="mb-2 flex items-center gap-2 font-semibold uppercase tracking-[0.12em] text-ash-light">
        <IconLock className="h-3.5 w-3.5" /> Private wallet required
      </p>
      <p className="mb-3 text-ash">
        {pw.simulated
          ? `Paper mode simulates Helius Privacy Rings. Enable the private wallet to ${action}.`
          : `All AGORAND payments are private (Helius Privacy Rings): amounts and balances are encrypted on-chain. Enable your private wallet to ${action}. You'll sign one key-derivation message; first-time setup also registers it on-chain.`}
      </p>
      {pw.unavailableReason ? (
        <p className="flex items-start gap-2 font-semibold" role="alert" data-testid="privacy-unavailable">
          <IconAlert className="mt-0.5 h-4 w-4 shrink-0" /> Private payments unavailable: {pw.unavailableReason}
        </p>
      ) : (
        <EnablePrivateWalletButton className="w-full" />
      )}
      {pw.progress && <p className="mt-2 text-ash" aria-live="polite">{pw.progress}</p>}
      {pw.error && (
        <p className="mt-2 flex items-start gap-2 font-semibold" role="alert" data-testid="private-wallet-error">
          <IconAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" /> {pw.error}
        </p>
      )}
    </div>
  );
}
