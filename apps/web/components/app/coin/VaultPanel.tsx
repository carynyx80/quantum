"use client";
import type { Vault, VaultWithdrawal } from "@qubit/shared";
import { formatDuration, formatMinutes, formatTokens, lamportsToSol } from "@/lib/format";
import { api } from "@/lib/api";
import { useAsync, useNow } from "@/lib/hooks";
import { useWsEvents } from "@/lib/ws";
import { CustodialNotice } from "../Custodial";
import { IconLock } from "../Icons";
import { AccountLink, Badge, Card, Empty, ErrorState, SectionTitle, Skeleton, Stat, TxLink } from "../ui";

export function WithdrawalRow({ w, now, actions, simulated }: { w: VaultWithdrawal; now: number; actions?: React.ReactNode; simulated?: boolean }) {
  const exec = Date.parse(w.executableAt);
  const left = exec - now;
  const open = w.status === "pending" || w.status === "executable";
  return (
    <li className="flex flex-col gap-2 rounded-xl border border-fg/10 p-3 sm:flex-row sm:items-center" data-testid="withdrawal-row">
      <div className="min-w-0 flex-1">
        <p className="font-mono text-sm">
          {w.asset === "sol" ? `${lamportsToSol(w.amount)} SOL` : `${formatTokens(w.amount)} tokens`}
        </p>
        <p className="text-xs text-ash">
          Requested {new Date(w.requestedAt).toLocaleString()} · executable {new Date(w.executableAt).toLocaleString()}
        </p>
      </div>
      <div className="flex items-center gap-2">
        {open ? (
          now === 0 ? (
            <Badge variant="muted">…</Badge>
          ) : left > 0 ? (
            <Badge variant="outline" data-testid="withdrawal-countdown"><IconLock className="h-3 w-3" />{formatDuration(left)}</Badge>
          ) : (
            <Badge variant="heavy">Executable</Badge>
          )
        ) : (
          <Badge variant={w.status === "executed" ? "solid" : "muted"}>{w.status}</Badge>
        )}
        {w.signature && <TxLink sig={w.signature} simulated={simulated} />}
        {actions}
      </div>
    </li>
  );
}

export function VaultSummary({ vault }: { vault: Vault }) {
  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      <Stat label="Tokens sealed" value={formatTokens(vault.tokenBalance)} />
      <Stat label="SOL sealed" value={`${lamportsToSol(vault.solBalanceLamports)} SOL`} />
      <Stat label="Timelock" value={formatMinutes(vault.timelockSeconds)} />
      <Stat label="Held by" value={<AccountLink addr={vault.address} />} />
    </div>
  );
}

/** Public view of a coin's dev vault — every pending dev sell is visible before it can execute. */
export function VaultPanel({ coinId, simulated }: { coinId: string; simulated: boolean }) {
  const { data, error, loading, reload, setData } = useAsync(() => api.coinVault(coinId), `vault:${coinId}`);
  const now = useNow(1000);
  useWsEvents((e) => {
    if (e.type === "vault.withdrawal" && e.withdrawal.coinId === coinId) {
      setData((v) => {
        if (!v) return v;
        const others = v.pendingWithdrawals.filter((w) => w.id !== e.withdrawal.id);
        return { ...v, pendingWithdrawals: [e.withdrawal, ...others] };
      });
    }
  });

  return (
    <Card data-testid="vault-panel">
      <SectionTitle right={<Badge variant="muted"><IconLock className="h-3 w-3" />WOTS sealed</Badge>}>Quantum vault</SectionTitle>
      {error ? (
        <ErrorState error={error} onRetry={reload} compact />
      ) : loading && data === undefined ? (
        <Skeleton className="h-24 w-full" />
      ) : !data ? (
        <Empty title="No vault" body="This coin has no dev vault on record." />
      ) : (
        <>
          <VaultSummary vault={data} />
          <p className="mt-4 text-xs text-ash">
            Holders see this sell {formatMinutes(data.timelockSeconds)} early. Every dev withdrawal is announced here and the QUBIT service only executes it after the timelock.
            Unlike other payments, pending vault withdrawals are deliberately public with amounts (anti-rug): holders must be able to see a dev sell coming.
          </p>
          {data.pendingWithdrawals.length === 0 ? (
            <p className="mt-3 text-sm text-ash">No pending withdrawals.</p>
          ) : (
            <ul className="mt-3 space-y-2">
              {data.pendingWithdrawals.map((w) => <WithdrawalRow key={w.id} w={w} now={now} simulated={simulated} />)}
            </ul>
          )}
        </>
      )}
      <CustodialNotice topic="vault" className="mt-4" />
    </Card>
  );
}
