"use client";
import type { PlatformConfig } from "@qubit/shared";
import { useEffect, useState } from "react";
import { useConfig } from "@/components/app/ConfigProvider";
import { IconAlert } from "@/components/app/Icons";
import { useSession } from "@/components/app/SessionProvider";
import { useToast } from "@/components/app/Toast";
import { Card, Empty, ErrorState, PageHeader, SectionTitle, Skeleton, TxLink } from "@/components/app/ui";
import { type AdminBlob, api, errorMessage } from "@/lib/api";
import { lamportsToSol, solToLamports } from "@/lib/format";
import { useAsync } from "@/lib/hooks";

type AdminConfig = PlatformConfig & AdminBlob;

function KV({ value, depth = 0 }: { value: unknown; depth?: number }) {
  if (value === null || value === undefined) return <span className="text-ash">—</span>;
  if (typeof value !== "object") return <span className="font-mono">{String(value)}</span>;
  if (Array.isArray(value)) {
    if (!value.length) return <span className="text-ash">empty</span>;
    return (
      <ul className="space-y-1">
        {value.slice(0, 50).map((v, i) => (
          <li key={i} className="rounded-xl bg-fg/[0.03] p-2"><KV value={v} depth={depth + 1} /></li>
        ))}
      </ul>
    );
  }
  return (
    <dl className={`grid grid-cols-[minmax(0,140px)_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs ${depth ? "" : ""}`}>
      {Object.entries(value as Record<string, unknown>).map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="truncate text-ash">{k}</dt>
          <dd className="min-w-0 break-words">{depth > 2 ? <span className="font-mono">{JSON.stringify(v)}</span> : <KV value={v} depth={depth + 1} />}</dd>
        </div>
      ))}
    </dl>
  );
}

function StatusCard({ title, load, k }: { title: string; load: () => Promise<unknown>; k: string }) {
  const { data, error, loading, reload } = useAsync(load, k);
  return (
    <Card>
      <SectionTitle right={<button className="text-xs underline underline-offset-2" onClick={reload}>Refresh</button>}>{title}</SectionTitle>
      {error ? <ErrorState error={error} onRetry={reload} compact /> : loading && data === undefined ? <Skeleton className="h-24 w-full" /> : <KV value={data} />}
    </Card>
  );
}

function Num({ label, value, onChange, suffix }: { label: string; value: string; onChange: (v: string) => void; suffix?: string }) {
  return (
    <label className="block">
      <span className="label">{label}{suffix ? ` (${suffix})` : ""}</span>
      <input className="input font-mono" inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

function ConfigEditor({ cfg, onSaved }: { cfg: AdminConfig; onSaved: (c: AdminConfig) => void }) {
  const toast = useToast();
  const [fee, setFee] = useState(lamportsToSol(cfg.launchFeeLamports, 9).replace(/,/g, ""));
  const [holder, setHolder] = useState(String(cfg.holderShareBps));
  const [buyback, setBuyback] = useState(String(cfg.buybackBps));
  const [reserve, setReserve] = useState(String(cfg.reserveBps));
  const [wMin, setWMin] = useState(String(cfg.superpositionMinWindowSec));
  const [wMax, setWMax] = useState(String(cfg.superpositionMaxWindowSec));
  const [timelock, setTimelock] = useState(String(cfg.vaultTimelockSec));
  const [cap, setCap] = useState(lamportsToSol(cfg.perWalletCommitCapLamports, 9).replace(/,/g, ""));
  const [cloneRules, setCloneRules] = useState(cfg.cloneRules !== undefined ? JSON.stringify(cfg.cloneRules, null, 2) : "");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const int = (s: string) => (/^\d+$/.test(s.trim()) ? Number(s.trim()) : NaN);
  const sum = int(holder) + int(buyback) + int(reserve);
  const sumOk = sum === 10_000;

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    const feeL = solToLamports(fee);
    const capL = solToLamports(cap);
    if (feeL === null || capL === null) return setErr("Invalid SOL amount.");
    if (!sumOk) return setErr("Fee split must sum to exactly 10000 bps.");
    const [mn, mx, tl] = [int(wMin), int(wMax), int(timelock)];
    if ([mn, mx, tl].some((n) => !Number.isFinite(n) || n <= 0)) return setErr("Window and timelock must be positive integers (seconds).");
    if (mn >= mx) return setErr("Window min must be below window max.");
    let rules: unknown;
    if (cloneRules.trim()) {
      try {
        rules = JSON.parse(cloneRules);
      } catch {
        return setErr("Clone rules must be valid JSON.");
      }
    }
    setBusy(true);
    try {
      const patch: Partial<PlatformConfig> & AdminBlob = {
        launchFeeLamports: feeL.toString(),
        holderShareBps: int(holder),
        buybackBps: int(buyback),
        reserveBps: int(reserve),
        superpositionMinWindowSec: mn,
        superpositionMaxWindowSec: mx,
        vaultTimelockSec: tl,
        perWalletCommitCapLamports: capL.toString(),
        ...(rules !== undefined ? { cloneRules: rules } : {}),
      };
      const next = await api.admin.patchConfig(patch);
      onSaved({ ...cfg, ...patch, ...(next ?? {}) });
      toast({ kind: "success", title: "Config saved" });
    } catch (e2) {
      setErr(errorMessage(e2));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <SectionTitle>Platform config</SectionTitle>
      <form onSubmit={save} className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <Num label="Launch fee" suffix="SOL" value={fee} onChange={setFee} />
          <Num label="Per-wallet commit cap" suffix="SOL" value={cap} onChange={setCap} />
        </div>
        <div>
          <div className="grid gap-3 sm:grid-cols-3">
            <Num label="Holder share" suffix="bps" value={holder} onChange={setHolder} />
            <Num label="Buyback" suffix="bps" value={buyback} onChange={setBuyback} />
            <Num label="Reserve" suffix="bps" value={reserve} onChange={setReserve} />
          </div>
          <p className={`mt-1 flex items-center gap-1 text-xs ${sumOk ? "text-ash" : "font-bold"}`} data-testid="bps-sum">
            {!sumOk && <IconAlert className="h-3.5 w-3.5" />}Sum: {Number.isFinite(sum) ? sum : "—"} / 10000
          </p>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <Num label="Window min" suffix="sec" value={wMin} onChange={setWMin} />
          <Num label="Window max" suffix="sec" value={wMax} onChange={setWMax} />
          <Num label="Vault timelock" suffix="sec" value={timelock} onChange={setTimelock} />
        </div>
        <label className="block">
          <span className="label">Clone rules (JSON)</span>
          <textarea className="input min-h-[96px] py-3 font-mono text-xs" value={cloneRules} onChange={(e) => setCloneRules(e.target.value)} placeholder={cfg.cloneRules === undefined ? "Not exposed by the API" : ""} />
        </label>
        {err && <p className="flex items-start gap-2 text-sm font-semibold" role="alert"><IconAlert className="mt-0.5 h-4 w-4 shrink-0" />{err}</p>}
        <button className="btn-primary" disabled={busy || !sumOk}>{busy ? "Saving…" : "Save config"}</button>
      </form>
    </Card>
  );
}

function Pauses({ cfg, onSaved }: { cfg: AdminConfig; onSaved: (c: AdminConfig) => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const toggle = async (k: keyof PlatformConfig["paused"]) => {
    const paused = { ...cfg.paused, [k]: !cfg.paused[k] };
    setBusy(k);
    try {
      await api.admin.patchConfig({ paused });
      onSaved({ ...cfg, paused });
      toast({ kind: paused[k] ? "error" : "success", title: `${k} ${paused[k] ? "paused" : "resumed"}` });
    } catch (e) {
      toast({ kind: "error", title: "Couldn't update pause", body: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  };
  return (
    <Card>
      <SectionTitle>Pause switches</SectionTitle>
      <ul className="space-y-2">
        {(["global", "launches", "payouts", "batches"] as const).map((k) => (
          <li key={k} className={`flex items-center justify-between rounded-2xl p-3 ${cfg.paused[k] ? "bg-fg/[0.05] ring-2 ring-inset ring-fg" : "bg-fg/[0.03]"}`}>
            <span className="flex items-center gap-2 text-sm capitalize">{cfg.paused[k] && <IconAlert className="h-4 w-4" />}{k}</span>
            <button
              role="switch"
              aria-checked={cfg.paused[k]}
              aria-label={`Pause ${k}`}
              disabled={busy === k}
              onClick={() => toggle(k)}
              className={`relative h-7 w-12 rounded-full transition-colors ${cfg.paused[k] ? "bg-fg" : "border border-fg/30 bg-black/40"}`}
            >
              <span className={`absolute top-1 h-5 w-5 rounded-full transition-all ${cfg.paused[k] ? "left-6 bg-black" : "left-1 bg-ash"}`} />
            </button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Moderation() {
  const toast = useToast();
  const [id, setId] = useState("");
  const [busy, setBusy] = useState(false);
  const act = async (body: { hidden?: boolean; flagged?: boolean }) => {
    if (!id.trim()) return;
    setBusy(true);
    try {
      await api.admin.coinFlag(id.trim(), body);
      toast({ kind: "success", title: "Coin updated", body: JSON.stringify(body) });
    } catch (e) {
      toast({ kind: "error", title: "Moderation failed", body: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <SectionTitle>Flag / hide coins</SectionTitle>
      <input className="input font-mono" placeholder="Coin id" value={id} onChange={(e) => setId(e.target.value)} aria-label="Coin id" />
      <div className="mt-3 grid grid-cols-2 gap-2">
        <button className="btn-ghost" disabled={busy || !id} onClick={() => act({ flagged: true })}>Flag</button>
        <button className="btn-ghost" disabled={busy || !id} onClick={() => act({ flagged: false })}>Unflag</button>
        <button className="btn-ghost border-2 border-fg" disabled={busy || !id} onClick={() => act({ hidden: true })}>Hide</button>
        <button className="btn-ghost" disabled={busy || !id} onClick={() => act({ hidden: false })}>Unhide</button>
      </div>
    </Card>
  );
}

function Faucet({ cfg }: { cfg: AdminConfig }) {
  const toast = useToast();
  const { session } = useSession();
  const [wallet, setWallet] = useState(session?.wallet ?? "");
  const [busy, setBusy] = useState(false);
  const [sig, setSig] = useState<{ s: string; sim: boolean } | null>(null);
  if (cfg.cluster !== "devnet") return null;
  const go = async () => {
    setBusy(true);
    try {
      const r = await api.admin.faucet(wallet.trim());
      setSig({ s: r.signature, sim: r.simulated });
      toast({ kind: "success", title: "Faucet sent" });
    } catch (e) {
      toast({ kind: "error", title: "Faucet failed", body: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <SectionTitle>Devnet faucet</SectionTitle>
      <div className="flex gap-2">
        <input className="input font-mono" value={wallet} onChange={(e) => setWallet(e.target.value)} aria-label="Wallet" placeholder="Wallet address" />
        <button className="btn-primary shrink-0" disabled={busy || !wallet} onClick={go}>{busy ? "Sending…" : "Airdrop"}</button>
      </div>
      {sig && <p className="mt-2 text-xs text-ash"><TxLink sig={sig.s} simulated={sig.sim} /></p>}
    </Card>
  );
}

export default function AdminPage() {
  const { session, status } = useSession();
  const { reload: reloadPublicConfig } = useConfig();
  const isAdmin = !!session?.isAdmin;
  const { data, error, reload, setData } = useAsync(() => api.admin.config(), isAdmin ? "admin-config" : null);
  const [cfg, setCfg] = useState<AdminConfig | undefined>(undefined);
  useEffect(() => setCfg(data), [data]);
  const saved = (c: AdminConfig) => {
    setCfg(c);
    setData(c);
    reloadPublicConfig();
  };

  if (status === "loading" || status === "signing") return <Skeleton className="h-[200px] w-full rounded-3xl" />;
  if (!isAdmin) return <Empty title="Not authorized" body="This area is restricted to platform administrators." />;

  return (
    <div>
      <PageHeader eyebrow="Restricted" title="Admin" subtitle="Platform controls. Every change is applied server-side and logged." />
      {error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : !cfg ? (
        <Skeleton className="h-[400px] w-full rounded-3xl" />
      ) : (
        <div className="grid gap-6 lg:grid-cols-2">
          <div className="space-y-6">
            <ConfigEditor key={JSON.stringify(cfg)} cfg={cfg} onSaved={saved} />
            <Moderation />
          </div>
          <div className="space-y-6">
            <Pauses cfg={cfg} onSaved={saved} />
            <Faucet cfg={cfg} />
            <StatusCard title="Reconciliation" load={() => api.admin.recon()} k="admin-recon" />
            <StatusCard title="Payout queue" load={() => api.admin.payouts()} k="admin-payouts" />
            <StatusCard title="Tx sender health" load={() => api.admin.txSender()} k="admin-txsender" />
          </div>
        </div>
      )}
    </div>
  );
}
