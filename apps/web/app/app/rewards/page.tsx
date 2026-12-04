"use client";
import { type Payout, QUBIT_TIERS } from "@qubit/shared";
import { useWallet } from "@solana/wallet-adapter-react";
import { useRef, useState } from "react";
import { useConfig } from "@/components/app/ConfigProvider";
import { IconAlert } from "@/components/app/Icons";
import { useSession } from "@/components/app/SessionProvider";
import { useToast } from "@/components/app/Toast";
import { Badge, Card, ErrorState, NeedWallet, Numeral, PageHeader, SectionTitle, Skeleton, Stat, TxLink } from "@/components/app/ui";
import { api, errorMessage } from "@/lib/api";
import { uuid } from "@/lib/crypto";
import { bpsToPct, formatTokens, lamportsToSol, toBigInt } from "@/lib/format";
import { useAsync } from "@/lib/hooks";

/** Payouts are sent privately; AGORAND holds them until the recipient has a registered private wallet. */
function payoutLabel(status: Payout["status"]): string {
  if (status === "awaiting_registration") return "waiting for your private wallet (enable it in Portfolio)";
  if (status === "pending") return "pending";
  return status;
}

export default function RewardsPage() {
  const { publicKey } = useWallet();
  const { session } = useSession();
  const { config } = useConfig();
  // Rewards are owner-only on the API: only the signed-in wallet's own summary is requested.
  const wallet = session?.wallet ?? null;
  const connected = publicKey?.toBase58() ?? null;
  const { data, error, reload } = useAsync(() => api.rewards(wallet ?? ""), wallet ? `rewards:${wallet}` : null);
  const [pending, setPending] = useState(false);
  const [last, setLast] = useState<Payout | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const idem = useRef<string | null>(null);
  const toast = useToast();

  const claimable = toBigInt(data?.claimableLamports) ?? 0n;
  const payoutsPaused = config?.paused.payouts || config?.paused.global;

  const claim = async () => {
    if (pending) return;
    setErr(null);
    idem.current ??= uuid(); // stable across retries until success
    setPending(true);
    try {
      const { payout } = await api.rewardsClaim(idem.current);
      setLast(payout);
      idem.current = null;
      toast({ kind: payout.status === "failed" ? "error" : "success", title: payout.status === "paid" ? "Rewards paid" : `Payout ${payoutLabel(payout.status)}`, body: `${lamportsToSol(payout.lamports)} SOL` });
      reload();
    } catch (e) {
      setErr(errorMessage(e));
    } finally {
      setPending(false);
    }
  };

  return (
    <div>
      <PageHeader eyebrow="Fee share" title="Rewards" subtitle={config ? `Holders of $qAGORAND share ${bpsToPct(config.holderShareBps)} of platform fees.` : "Holders of $qAGORAND share platform fees."} />
      {!wallet ? (
        connected ? (
          <Card><p className="text-sm text-ash">Rewards are private: sign in from the wallet menu to see yours.</p></Card>
        ) : (
          <NeedWallet what="see and claim rewards" />
        )
      ) : error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : !data ? (
        <Skeleton className="h-[200px] w-full rounded-3xl" />
      ) : (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
          <Card>
            <SectionTitle right={<Badge variant={data.tier === "none" ? "muted" : "solid"} data-testid="tier">{data.tier}</Badge>}>Your rewards</SectionTitle>
            <Numeral label="Claimable" value={lamportsToSol(data.claimableLamports)} unit="SOL" size="lg" testId="claimable" />
            <div className="qb-hair my-6" />
            <div className="grid grid-cols-3 gap-4">
              <Stat label="$qAGORAND balance" value={formatTokens(data.qubitBalance)} />
              <Stat label="Accrued" value={`${lamportsToSol(data.accruedLamports)} SOL`} />
              <Stat label="Claimed" value={`${lamportsToSol(data.claimedLamports)} SOL`} />
            </div>
            {session ? (
              <button className="btn-primary mt-8" onClick={claim} disabled={pending || claimable <= 0n || !!payoutsPaused} data-testid="claim">
                {pending ? "Claiming…" : claimable > 0n ? `Claim ${lamportsToSol(claimable)} SOL` : "Nothing to claim"}
              </button>
            ) : (
              <p className="mt-5 text-sm text-ash">Sign in from the wallet menu to claim.</p>
            )}
            {payoutsPaused && <p className="mt-2 flex items-center gap-2 text-sm font-semibold"><IconAlert className="h-4 w-4" />Payouts are paused.</p>}
            {err && <p className="mt-2 flex items-start gap-2 text-sm font-semibold" role="alert"><IconAlert className="mt-0.5 h-4 w-4 shrink-0" />{err}</p>}
            {last && (
              <p className="mt-2 text-xs text-ash" data-testid="payout">
                Payout {lamportsToSol(last.lamports)} SOL · <span className="font-semibold text-fg">{payoutLabel(last.status)}</span>
                {last.signature && <> · <TxLink sig={last.signature} simulated={config?.mode !== "live"} /></>}
                {last.error && <> · {last.error}</>}
              </p>
            )}
          </Card>
          <Card quiet>
            <SectionTitle>Tiers</SectionTitle>
            <ul className="space-y-2 text-sm">
              {QUBIT_TIERS.map((t) => (
                <li key={t.tier} className={`flex items-center justify-between rounded-2xl p-4 ${data.tier === t.tier ? "bg-fg/[0.06] ring-1 ring-inset ring-fg/60" : "bg-fg/[0.02]"}`}>
                  <span className="font-medium capitalize">{t.tier}</span>
                  <span className="font-mono text-xs text-ash">≥ {formatTokens(t.minBalance, 0)} · −{bpsToPct(t.launchDiscountBps)} fee · {t.earlyAccessSec}s early</span>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      )}
    </div>
  );
}
