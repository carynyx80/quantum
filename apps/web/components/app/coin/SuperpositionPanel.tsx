"use client";
import type { Coin, Commit, PlatformConfig } from "@qubit/shared";
import { useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { toBigInt, formatDuration, formatPrice, formatTokens, lamportsToSol, solToLamports } from "@/lib/format";
import { useAsync, useNow } from "@/lib/hooks";
import { useIntentFlow } from "@/lib/useIntent";
import { useWsEvents } from "@/lib/ws";
import { CustodialNotice } from "../Custodial";
import { IconAlert, IconSuperposition } from "../Icons";
import { IntentStatusLine } from "../IntentStatus";
import { PrivateWalletRequired } from "../privacy/PrivateWalletRequired";
import { usePrivateWallet } from "../privacy/PrivateWalletProvider";
import { useSession } from "../SessionProvider";
import { useToast } from "../Toast";
import { useWalletModal } from "../WalletProviders";
import { Card, ErrorState, Numeral, SectionTitle, Skeleton, Stat, TxLink } from "../ui";

const mins = (ms: number) => {
  const m = ms / 60_000;
  return Number.isInteger(m) ? `${m}m` : `${m.toFixed(1)}m`;
};

/** Window text only — the exact collapse moment is never shown. */
export function windowLabel(coin: Pick<Coin, "createdAt">, start: string, end: string) {
  const t0 = Date.parse(coin.createdAt);
  const s = Date.parse(start) - t0;
  const e = Date.parse(end) - t0;
  return `Collapse between T+${mins(Math.max(0, s))} and T+${mins(Math.max(0, e))}`;
}

export function SuperpositionPanel({ coin, config, onCollapsed }: { coin: Coin; config: PlatformConfig | undefined; onCollapsed?: () => void }) {
  const { data, error, loading, reload, setData } = useAsync(() => api.coinBatch(coin.id), `batch:${coin.id}`);
  const now = useNow(1000);
  const { session } = useSession();
  const { setOpen } = useWalletModal();
  const toast = useToast();
  const flow = useIntentFlow();
  const pw = usePrivateWallet();
  const privateReady = pw.ready && !pw.unavailableReason;
  const busy = flow.busy;
  const [amount, setAmount] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const { newAttempt } = flow;
  useEffect(() => {
    newAttempt(); // different amount -> different intent
  }, [amount, newAttempt]);
  const paper = config?.mode !== "live";
  // My commits (open batches) + my holdings (fill after collapse) come from the profile endpoint.
  const wallet = session?.wallet ?? null;
  const prof = useAsync(() => api.profile(wallet ?? ""), wallet ? `sp-profile:${wallet}:${coin.id}` : null);

  useWsEvents((e) => {
    if ((e.type === "batch.updated" || e.type === "batch.collapsed") && e.batch.coinId === coin.id) {
      setData({ batch: e.batch });
      if (e.type === "batch.collapsed") {
        prof.reload(); // pick up my fill (holdings)
        onCollapsed?.();
      }
    }
  });

  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading && !data)
    return (
      <Card className="h-[340px]">
        <Skeleton className="mb-4 h-5 w-40" />
        <Skeleton className="mb-2 h-10 w-full" />
        <Skeleton className="h-24 w-full" />
      </Card>
    );
  if (!data) return null;

  const { batch } = data;
  const byId = new Map<string, Commit>();
  for (const c of prof.data?.openCommits ?? []) if (c.coinId === coin.id && c.wallet === wallet) byId.set(c.id, c);
  const mine = [...byId.values()];
  const myLamports = mine.reduce((a, c) => a + (toBigInt(c.lamports) ?? 0n), 0n);
  const filled = mine.reduce((a, c) => a + (toBigInt(c.filledTokens) ?? 0n), 0n);
  const holding = toBigInt(prof.data?.holdings.find((h) => h.coinId === coin.id)?.amount) ?? 0n;
  const myTokens = filled > 0n ? filled : holding;
  const cap = toBigInt(batch.perWalletCapLamports || config?.perWalletCommitCapLamports || "0") ?? 0n;
  const remaining = cap > 0n ? (cap > myLamports ? cap - myLamports : 0n) : null;
  const ws = Date.parse(batch.windowStart);
  const we = Date.parse(batch.windowEnd);
  const collapsed = batch.collapsedAt !== null;
  const earlyUntil = batch.earlyAccessUntil ? Date.parse(batch.earlyAccessUntil) : null;
  const paused = config?.paused.batches || config?.paused.global;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const lamports = solToLamports(amount);
    if (lamports === null || lamports <= 0n) return setFormError("Enter a valid SOL amount (max 9 decimals).");
    if (remaining !== null && lamports > remaining) return setFormError(`Over your per-wallet cap. You can commit up to ${lamportsToSol(remaining)} SOL.`);
    if (busy) return;
    if (!privateReady) return setFormError("Enable your private wallet first.");
    try {
      const intent = await flow.run((idempotencyKey) => api.commit({ coinId: coin.id, lamports: lamports.toString(), idempotencyKey }));
      if (!intent) return; // error shown in the status line
      prof.reload();
      reload();
      if (intent.status === "settled") {
        setAmount("");
        toast({ kind: "success", title: "Committed to superposition", body: `${lamportsToSol(lamports)} SOL — everyone clears at one price.` });
      } else {
        toast({ kind: "error", title: `Commit ${intent.status}`, body: intent.error ?? undefined });
      }
    } catch (err) {
      setFormError(errorMessage(err));
    }
  };

  return (
    <Card className={collapsed ? "" : "qb-superpose qb-shimmer"} data-testid="superposition-panel">
      <SectionTitle right={<span className="font-mono text-[11px] text-ash">{batch.commitCount} commits</span>}>
        <span className="flex items-center gap-2">
          <IconSuperposition className={`h-4 w-4 ${collapsed ? "" : "qb-orbit"}`} />
          {collapsed ? "Collapsed" : "Superposition"}
        </span>
      </SectionTitle>

      {!collapsed ? (
        <>
          <p className="font-display text-2xl font-semibold tracking-tight" data-testid="collapse-window">{windowLabel(coin, batch.windowStart, batch.windowEnd)}</p>
          <p className="mt-1 text-sm text-ash" data-testid="window-state">
            {now === 0
              ? " "
              : now < ws
                ? `Window opens in ${formatDuration(ws - now)}. The exact moment inside it is sealed.`
                : now < we
                  ? `Window open — collapse can happen any moment in the next ${formatDuration(we - now)}.`
                  : "Window closed — collapsing…"}
          </p>
          <div className="mt-6 grid grid-cols-2 gap-4">
            <Numeral label="Total committed" value={lamportsToSol(batch.totalCommittedLamports)} unit="SOL" testId="commit-total" />
            <Stat label="Per-wallet cap" value={cap > 0n ? `${lamportsToSol(cap)} SOL` : "—"} />
          </div>
          {earlyUntil && now > 0 && now < earlyUntil && (
            <p className="mt-3 rounded-xl bg-fg/[0.03] p-2 text-xs text-ash">$qAGORAND holder early access active for {formatDuration(earlyUntil - now)}.</p>
          )}
          {session ? (
            <form onSubmit={submit} className="mt-4 space-y-2" data-testid="commit-form">
              <PrivateWalletRequired action="commit" />
              <label className="label" htmlFor="commit-amt">Commit SOL</label>
              <div className="flex gap-2">
                <input id="commit-amt" className="input font-mono" inputMode="decimal" placeholder="0.5" value={amount} onChange={(e) => setAmount(e.target.value)} disabled={busy || !!paused} />
                <button className="btn-primary shrink-0" disabled={busy || !amount || !!paused || !privateReady} data-testid="commit-submit">{busy ? (flow.state.stage === "signing" ? "Paying…" : flow.state.stage === "verifying" ? "Verifying…" : "Committing…") : "Commit"}</button>
              </div>
              <p className="text-xs text-ash">
                You&apos;ve committed {lamportsToSol(myLamports)} SOL{remaining !== null ? ` · ${lamportsToSol(remaining)} SOL left under cap` : ""}. All commits clear together at one price — no sniping.
              </p>
              {paused && <p className="flex items-center gap-2 text-sm font-semibold"><IconAlert className="h-4 w-4" />Commits are paused by the platform.</p>}
              {formError && <p role="alert" className="flex items-start gap-2 text-sm font-semibold"><IconAlert className="mt-0.5 h-4 w-4 shrink-0" />{formError}</p>}
              <IntentStatusLine state={flow.state} canResume={flow.canResume} onResume={() => void flow.resume()} testId="commit-intent" />
            </form>
          ) : (
            <button className="btn-primary mt-4 w-full" onClick={() => setOpen(true)}>Connect wallet to commit</button>
          )}
        </>
      ) : (
        <div data-testid="collapse-result">
          <p className="qb-eyebrow">Clearing price — everyone paid the same</p>
          <p className="qb-numeral mt-2 font-display text-4xl font-medium sm:text-5xl" data-testid="clearing-price">
            {formatPrice(batch.clearingPriceSol)} <span className="font-mono text-xs font-normal tracking-normal text-ash">SOL</span>
          </p>
          <div className="mt-6 grid grid-cols-2 gap-4">
            <Stat label="Total committed" value={`${lamportsToSol(batch.totalCommittedLamports)} SOL`} />
            <Stat label="Commits" value={batch.commitCount} />
            <Stat label="Your commit" value={`${lamportsToSol(myLamports)} SOL`} />
            <Stat label="Your fill" value={myTokens > 0n ? `${formatTokens(myTokens)} ${coin.ticker}` : mine.length || prof.loading ? "Settling…" : "—"} testId="my-fill" />
          </div>
          {coin.revealedSeed && (
            <p className="mt-3 break-all font-mono text-[10px] text-ash">revealed seed {coin.revealedSeed} · commitment {coin.seedCommitment}</p>
          )}
        </div>
      )}
      <MyCommits commits={mine} simulated={paper} />
      <CustodialNotice topic="batch" className="mt-4" />
    </Card>
  );
}

function MyCommits({ commits, simulated }: { commits: Commit[]; simulated: boolean }) {
  if (!commits.length) return null;
  return (
    <ul className="mt-5 space-y-1.5 pt-1 text-xs">
      {commits.map((c) => (
        <li key={c.id} className="flex justify-between gap-2 font-mono">
          <span>{lamportsToSol(c.lamports)} SOL</span>
          <span className="text-ash">{c.filledTokens ? `${formatTokens(c.filledTokens)} filled` : "pending"}</span>
          {c.signature && <TxLink sig={c.signature} simulated={simulated} />}
        </li>
      ))}
    </ul>
  );
}
