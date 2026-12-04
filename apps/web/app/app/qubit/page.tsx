"use client";
import { QUBIT_TIERS } from "@qubit/shared";
import { useConfig } from "@/components/app/ConfigProvider";
import { AccountLink, Badge, Card, ErrorState, PageHeader, SectionTitle, Skeleton, Stat } from "@/components/app/ui";
import { bpsToPct, formatTokens, lamportsToSol } from "@/lib/format";

export default function QubitTokenPage() {
  const { config, error, reload } = useConfig();
  return (
    <div>
      <PageHeader title="$QUBIT" subtitle="The platform token. Holders share fees, get launch discounts and superposition early access." />
      {error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : !config ? (
        <Skeleton className="h-[240px] w-full rounded-2xl" />
      ) : (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card>
            <SectionTitle right={config.tokenMint ? <Badge variant="solid">Launched</Badge> : <Badge variant="muted">Not launched yet</Badge>}>Token</SectionTitle>
            <div className="grid grid-cols-2 gap-4">
              <Stat label="Mint" value={config.tokenMint ? <AccountLink addr={config.tokenMint} /> : "Not launched yet"} testId="qubit-mint" />
              <Stat label="Company wallet" value={config.companyWallet ? <AccountLink addr={config.companyWallet} /> : "—"} />
              <Stat label="Launch fee" value={`${lamportsToSol(config.launchFeeLamports)} SOL`} />
              <Stat label="Network" value={`${config.mode} · ${config.cluster}`} />
            </div>
          </Card>
          <Card>
            <SectionTitle>Fee split</SectionTitle>
            <div className="space-y-3">
              {[
                { label: "Holders", bps: config.holderShareBps },
                { label: "Buyback", bps: config.buybackBps },
                { label: "Reserve", bps: config.reserveBps },
              ].map((r) => (
                <div key={r.label}>
                  <div className="mb-1 flex justify-between text-sm">
                    <span>{r.label}</span>
                    <span className="font-mono">{bpsToPct(r.bps)}</span>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-graphite">
                    <div className="h-full bg-fg" style={{ width: `${r.bps / 100}%` }} />
                  </div>
                </div>
              ))}
            </div>
          </Card>
          <Card className="lg:col-span-2">
            <SectionTitle>Holder tiers</SectionTitle>
            <div className="grid gap-3 sm:grid-cols-3">
              {QUBIT_TIERS.map((t) => (
                <div key={t.tier} className="rounded-xl border border-fg/10 p-4">
                  <p className="text-lg font-semibold capitalize">{t.tier}</p>
                  <p className="mt-1 font-mono text-xs text-ash">≥ {formatTokens(t.minBalance, 0)} $QUBIT</p>
                  <ul className="mt-3 space-y-1 text-sm">
                    <li>−{bpsToPct(t.launchDiscountBps)} launch fee</li>
                    <li>{t.earlyAccessSec}s superposition early access</li>
                    <li>Pro-rata fee share</li>
                  </ul>
                </div>
              ))}
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}
