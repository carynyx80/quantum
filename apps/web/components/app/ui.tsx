"use client";
import type { CloneStatus, CoinStatus } from "@qubit/shared";
import { solscanAccount, solscanTx } from "@qubit/shared";
import { ApiError, errorMessage } from "@/lib/api";
import { CLUSTER } from "@/lib/env";
import { IconAlert, IconExternal } from "./Icons";

export function Skeleton({ className = "" }: { className?: string }) {
  return <div className={`animate-pulse rounded-lg bg-graphite ${className}`} aria-hidden />;
}

export function PageHeader({ title, subtitle, children }: { title: string; subtitle?: string; children?: React.ReactNode }) {
  return (
    <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{title}</h1>
        {subtitle && <p className="mt-1 max-w-2xl text-sm text-ash">{subtitle}</p>}
      </div>
      {children}
    </div>
  );
}

export function Card({ children, className = "", ...rest }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={`glass p-4 sm:p-5 ${className}`} {...rest}>
      {children}
    </div>
  );
}

export function SectionTitle({ children, right }: { children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="mb-3 flex items-center justify-between gap-2">
      <h2 className="text-xs font-semibold uppercase tracking-[0.16em] text-ash">{children}</h2>
      {right}
    </div>
  );
}

/** Explicit error / API offline state with retry. */
export function ErrorState({ error, onRetry, compact = false }: { error: unknown; onRetry?: () => void; compact?: boolean }) {
  const offline = error instanceof ApiError && error.offline;
  return (
    <div role="alert" data-testid={offline ? "api-offline" : "error-state"} className={`flex items-start gap-3 rounded-2xl border-2 border-fg/60 bg-ink ${compact ? "p-3" : "p-5"}`}>
      <IconAlert className="mt-0.5 h-5 w-5 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="font-semibold">{offline ? "API offline" : "Couldn't load this"}</p>
        <p className="mt-0.5 break-words text-sm text-ash">
          {offline ? "The QUBIT API isn't reachable right now. No data is shown rather than stale or made-up numbers." : errorMessage(error)}
        </p>
      </div>
      {onRetry && (
        <button className="btn-ghost shrink-0 px-4" onClick={onRetry}>
          Retry
        </button>
      )}
    </div>
  );
}

export function Empty({ title, body, children }: { title: string; body?: string; children?: React.ReactNode }) {
  return (
    <div className="rounded-2xl border border-dashed border-fg/10 p-8 text-center">
      <p className="font-medium">{title}</p>
      {body && <p className="mx-auto mt-1 max-w-md text-sm text-ash">{body}</p>}
      {children && <div className="mt-4">{children}</div>}
    </div>
  );
}

export function Badge({ children, variant = "outline", className = "", ...rest }: { children: React.ReactNode; variant?: "solid" | "outline" | "heavy" | "muted"; className?: string } & React.HTMLAttributes<HTMLSpanElement>) {
  const v =
    variant === "solid"
      ? "bg-fg text-black"
      : variant === "heavy"
        ? "border-2 border-fg text-fg font-bold"
        : variant === "muted"
          ? "border border-fg/10 text-ash"
          : "border border-fg/25 text-fg";
  return (
    <span className={`inline-flex h-6 items-center gap-1 whitespace-nowrap rounded-full px-2 text-[10px] font-semibold uppercase tracking-[0.12em] ${v} ${className}`} {...rest}>
      {children}
    </span>
  );
}

export function ScoreBadge({ score, size = "sm" }: { score: number; size?: "sm" | "lg" }) {
  const strong = score >= 70;
  return (
    <span
      title="Quantum Score (0–100)"
      data-testid="score-badge"
      className={`inline-flex items-center justify-center rounded-full font-mono font-semibold ${strong ? "bg-fg text-black" : score < 40 ? "border border-dashed border-ash text-ash" : "border border-fg/40 text-fg"} ${
        size === "lg" ? "h-14 min-w-14 px-3 text-xl" : "h-6 min-w-9 px-2 text-[11px]"
      }`}
    >
      Q{score}
    </span>
  );
}

export function CloneBadge({ status }: { status: CloneStatus }) {
  if (status === "copy")
    return (
      <Badge variant="heavy" data-testid="badge-copy">
        <IconAlert className="h-3 w-3" /> Copy
      </Badge>
    );
  if (status === "original") return <Badge variant="solid" data-testid="badge-original">Original</Badge>;
  return <Badge variant="muted">Unique</Badge>;
}

export function StatusBadge({ status }: { status: CoinStatus }) {
  if (status === "superposition")
    return (
      <Badge variant="outline" className="qb-superpose" data-testid="status-superposition">
        <span className="h-1.5 w-1.5 animate-ping rounded-full bg-fg" /> Superposition
      </Badge>
    );
  if (status === "collapsing") return <Badge variant="heavy">Collapsing</Badge>;
  if (status === "live") return <Badge variant="solid">Live</Badge>;
  if (status === "failed") return <Badge variant="heavy"><IconAlert className="h-3 w-3" /> Failed</Badge>;
  return <Badge variant="muted">{status}</Badge>;
}

export function TxLink({ sig, simulated }: { sig: string; simulated?: boolean }) {
  if (simulated) return <span className="font-mono text-xs text-ash" title={sig}>simulated · {sig.slice(0, 8)}…</span>;
  return (
    <a href={solscanTx(sig, CLUSTER)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-mono text-xs underline decoration-fg/30 underline-offset-2 hover:decoration-fg">
      {sig.slice(0, 8)}… <IconExternal className="h-3 w-3" />
    </a>
  );
}

export function AccountLink({ addr, label }: { addr: string; label?: string }) {
  return (
    <a href={solscanAccount(addr, CLUSTER)} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-mono text-xs underline decoration-fg/30 underline-offset-2 hover:decoration-fg">
      {label ?? `${addr.slice(0, 4)}…${addr.slice(-4)}`} <IconExternal className="h-3 w-3" />
    </a>
  );
}

export function Stat({ label, value, testId }: { label: string; value: React.ReactNode; testId?: string }) {
  return (
    <div className="min-w-0">
      <p className="text-[10px] uppercase tracking-[0.14em] text-ash">{label}</p>
      <p className="mt-0.5 truncate font-mono text-sm" data-testid={testId}>{value}</p>
    </div>
  );
}

export function Tabs<T extends string>({ value, onChange, items, label }: { value: T; onChange: (v: T) => void; items: { id: T; label: string }[]; label: string }) {
  return (
    <div role="tablist" aria-label={label} className="flex gap-1 overflow-x-auto rounded-full border border-fg/10 bg-ink p-1 [scrollbar-width:none]">
      {items.map((t) => (
        <button
          key={t.id}
          role="tab"
          aria-selected={value === t.id}
          onClick={() => onChange(t.id)}
          className={`min-h-[40px] shrink-0 whitespace-nowrap rounded-full px-4 text-sm transition-colors ${value === t.id ? "bg-fg text-black" : "text-ash hover:text-fg"}`}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

export function NeedWallet({ what }: { what: string }) {
  return <Empty title="Connect your wallet" body={`Connect and sign in to ${what}.`} />;
}
