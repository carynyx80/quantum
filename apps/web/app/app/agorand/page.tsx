"use client";
import { QUBIT_TIERS } from "@qubit/shared";
import { useConfig } from "@/components/app/ConfigProvider";
import { AccountLink, Badge, Card, ErrorState, Numeral, PageHeader, SectionTitle, Skeleton, Stat } from "@/components/app/ui";
import { bpsToPct, formatTokens, lamportsToSol } from "@/lib/format";

export default function AgorandTokenPage() {
  const { config, error, reload } = useConfig();
  return (
    <div>
      <PageHeader eyebrow="Platform token" title="$qAGORAND" subtitle="The platform token. Holders share fees, get launch discounts and superposition early access." />
      {error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : !config ? (
        <Skeleton className="h-[240px] w-full rounded-3xl" />
      ) : (
        <div className="grid gap-5 lg:grid-cols-2">
          <Card>
            <SectionTitle right={config.tokenMint ? <Badge variant="solid">Launched</Badge> : <Badge variant="muted">Not launched yet</Badge>}>Token</SectionTitle>
            <Numeral label="Launch fee" value={lamportsToSol(config.launchFeeLamports)} unit="SOL" size="lg" />
            <div className="qb-hair my-6" />
            <div className="grid grid-cols-2 gap-6">
              <Stat label="Mint" value={config.tokenMint ? <AccountLink addr={config.tokenMint} /> : "Not launched yet"} testId="agorand-mint" />
              <Stat label="Company wallet" value={config.companyWallet ? <AccountLink addr={config.companyWallet} /> : "—"} />
              <Stat label="Network" value={`${config.mode} · ${config.cluster}`} />
            </div>
          </Card>
          <Card>
            <SectionTitle>Fee split</SectionTitle>
            <div className="space-y-6">
              {[
                { label: "Holders", bps: config.holderShareBps },
                { label: "Buyback", bps: config.buybackBps },
                { label: "Reserve", bps: config.reserveBps },
              ].map((r) => (
                <div key={r.label}>
                  <div className="mb-2 flex items-baseline justify-between">
                    <span className="text-sm text-ash-light">{r.label}</span>
                    <span className="qb-numeral font-display text-2xl font-medium">{bpsToPct(r.bps)}</span>
                  </div>
                  <div className="h-px overflow-hidden bg-fg/[0.08]">
                    <div className="h-full bg-fg shadow-[0_0_10px_rgba(237,237,237,0.6)]" style={{ width: `${r.bps / 100}%` }} />
                  </div>
                </div>
              ))}
            </div>
          </Card>
          <Card quiet className="lg:col-span-2">
            <SectionTitle>Holder tiers</SectionTitle>
            <div className="grid gap-4 sm:grid-cols-3">
              {QUBIT_TIERS.map((t) => (
                <div key={t.tier} className="surface p-5">
                  <p className="font-display text-xl font-semibold capitalize">{t.tier}</p>
                  <p className="mt-1 font-mono text-xs text-ash">≥ {formatTokens(t.minBalance, 0)} $qAGORAND</p>
                  <ul className="mt-4 space-y-1.5 text-sm text-ash-light">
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
