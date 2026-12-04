"use client";
import type { PrivacyStatus } from "@qubit/shared";
import { useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { lamportsToSol, shortAddr, solToLamports, tokensToBase } from "@/lib/format";
import { useAsync } from "@/lib/hooks";
import { privacyErrorMessage } from "@/lib/privacy/errors";
import { WalletBridgeError } from "@/lib/privacy/walletBridge";
import { IconAlert, IconLock } from "../Icons";
import { useSession } from "../SessionProvider";
import { useToast } from "../Toast";
import { Card, SectionTitle, Stat, TxLink } from "../ui";
import { fmtAsset } from "./DepositConsentDialog";
import { EnablePrivateWalletButton } from "./PrivateWalletRequired";
import { usePrivateWallet } from "./PrivateWalletProvider";

export interface AssetOption { mint: string | null; label: string }

/** Portfolio: client-decrypted private balances, deposit / withdraw, payouts QUBIT is holding until you register. */
export function PrivateWalletCard({ assets }: { assets: AssetOption[] }) {
  const pw = usePrivateWallet();
  const { session } = useSession();
  const toast = useToast();
  const status = useAsync<PrivacyStatus | null>(() => api.privacyStatus().catch(() => null), session ? `privacy-status:${session.wallet}:${pw.status}` : null);
  const [op, setOp] = useState<"deposit" | "withdraw">("deposit");
  const [assetIdx, setAssetIdx] = useState(0);
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [step, setStep] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [last, setLast] = useState<string | null>(null);

  const options: AssetOption[] = [{ mint: null, label: "SOL" }, ...assets.filter((a) => a.mint !== null)];
  const asset = options[Math.min(assetIdx, options.length - 1)]!;
  const labelOf = (mint: string | null) => (mint === null ? "SOL" : (options.find((o) => o.mint === mint)?.label ?? shortAddr(mint)));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    const base = asset.mint === null ? solToLamports(amount) : tokensToBase(amount);
    if (base === null || base <= 0n) return setErr("Enter a valid amount.");
    if (op === "withdraw") {
      const have = pw.balanceOf(asset.mint);
      if (have !== null && have < base) return setErr("That's more than your private balance.");
    }
    setBusy(true);
    try {
      const sig = op === "deposit" ? await pw.deposit({ mint: asset.mint, amount: base, onProgress: setStep }) : await pw.withdraw({ mint: asset.mint, amount: base, onProgress: setStep });
      setLast(sig);
      setAmount("");
      toast({ kind: "success", title: op === "deposit" ? "Deposited to private balance" : "Withdrawn to public wallet", body: fmtAsset(asset.mint, base, asset.label) });
    } catch (e2) {
      setErr(e2 instanceof WalletBridgeError ? e2.message : privacyErrorMessage(e2));
    } finally {
      setBusy(false);
      setStep(null);
    }
  };

  const pending = status.data?.pendingPayouts ?? 0;

  return (
    <Card data-testid="private-wallet-card">
      <SectionTitle right={<span className="inline-flex items-center gap-1 text-[10px] uppercase tracking-widest text-ash"><IconLock className="h-3 w-3" />Helius Privacy Rings</span>}>Private wallet</SectionTitle>
      {!pw.ready ? (
        <div className="space-y-3 text-sm">
          <p className="text-ash">
            Every QUBIT payment and payout is private: amounts and balances are encrypted on-chain and only your browser can decrypt them. Your keys are derived from one wallet
            signature and kept in memory only — never stored or sent anywhere.
          </p>
          {pw.unavailableReason ? (
            <p className="flex items-start gap-2 font-semibold" role="alert" data-testid="privacy-unavailable"><IconAlert className="mt-0.5 h-4 w-4 shrink-0" />Private payments unavailable: {pw.unavailableReason}</p>
          ) : (
            <EnablePrivateWalletButton />
          )}
          {pw.progress && <p className="text-xs text-ash" aria-live="polite">{pw.progress}</p>}
          {pw.error && <p className="flex items-start gap-2 text-xs font-semibold" role="alert" data-testid="private-wallet-error"><IconAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />{pw.error}</p>}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ash">
            <span data-testid="private-wallet-ready">
              Enabled{pw.simulated ? " · paper (simulated)" : ""}{pw.fingerprint && !pw.simulated ? ` · key ${pw.fingerprint}` : ""}
            </span>
            <span className="flex gap-2">
              <button type="button" className="underline underline-offset-2" onClick={() => void pw.refresh()} disabled={pw.refreshing}>{pw.refreshing ? "Syncing…" : "Refresh"}</button>
              <button type="button" className="underline underline-offset-2" onClick={pw.lock}>Lock</button>
            </span>
          </div>
          {pw.simulated ? (
            <p className="text-sm text-ash" data-testid="private-balances">Paper mode: private balances are simulated and not tracked.</p>
          ) : pw.balancesError ? (
            <p className="flex items-start gap-2 text-sm font-semibold" role="alert"><IconAlert className="mt-0.5 h-4 w-4 shrink-0" />Couldn&apos;t read your private balance: {pw.balancesError}</p>
          ) : pw.balances === null ? (
            <p className="text-sm text-ash" data-testid="private-balances">Decrypting your private balance…</p>
          ) : (
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3" data-testid="private-balances">
              <Stat label="SOL (private)" value={`${lamportsToSol(pw.balanceOf(null) ?? 0n, 6)} SOL`} testId="private-sol" />
              {pw.balances.filter((b) => b.mint !== null).map((b) => (
                <Stat key={b.mint} label={`${labelOf(b.mint)} (private)`} value={fmtAsset(b.mint, b.amount, labelOf(b.mint))} />
              ))}
            </div>
          )}

          <form onSubmit={submit} className="space-y-2 border-t border-fg/[0.06] pt-4" data-testid="private-transfer-form">
            <div role="tablist" aria-label="Private wallet action" className="grid grid-cols-2 gap-1 rounded-full border border-fg/10 p-1">
              {(["deposit", "withdraw"] as const).map((o) => (
                <button type="button" key={o} role="tab" aria-selected={op === o} onClick={() => setOp(o)} className={`min-h-[36px] rounded-full text-xs font-medium ${op === o ? "bg-fg text-black" : "text-ash"}`}>
                  {o === "deposit" ? "Deposit" : "Withdraw to public wallet"}
                </button>
              ))}
            </div>
            <div className="flex gap-2">
              <select aria-label="Asset" className="input w-32 shrink-0" value={assetIdx} onChange={(e) => setAssetIdx(Number(e.target.value))}>
                {options.map((o, i) => <option key={o.mint ?? "sol"} value={i}>{o.label}</option>)}
              </select>
              <input aria-label="Amount" className="input font-mono" inputMode="decimal" placeholder="0.1" value={amount} onChange={(e) => setAmount(e.target.value)} data-testid="private-amount" />
              <button className="btn-primary shrink-0" disabled={busy || !amount} data-testid="private-submit">{busy ? "Working…" : op === "deposit" ? "Deposit" : "Withdraw"}</button>
            </div>
            <p className="text-[11px] text-ash">
              {op === "deposit" ? "Deposits move funds from your public wallet into your private balance. The deposit itself is public on-chain." : "Withdrawals move funds to your public wallet address. The withdrawal is public on-chain."}
            </p>
            {step && <p className="text-xs text-ash" aria-live="polite">{step}</p>}
            {err && <p role="alert" className="flex items-start gap-2 text-xs font-semibold"><IconAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />{err}</p>}
            {last && <p className="text-xs text-ash">Last: <TxLink sig={last} simulated={pw.simulated} /></p>}
          </form>
        </div>
      )}
      {pending > 0 && (
        <p className="mt-4 rounded-xl border border-fg/15 p-3 text-xs" data-testid="pending-payouts">
          {pending} payout{pending === 1 ? "" : "s"} waiting for your private wallet. {status.data?.registered ? "They'll arrive privately shortly." : "Enable your private wallet to receive them — QUBIT only pays registered private wallets."}
        </p>
      )}
      {status.error ? <p className="mt-2 text-xs text-ash">{errorMessage(status.error)}</p> : null}
    </Card>
  );
}
