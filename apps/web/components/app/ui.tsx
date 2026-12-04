"use client";
import type { CloneStatus, CoinStatus } from "@qubit/shared";
import { solscanAccount, solscanTx } from "@qubit/shared";
import { ApiError, errorMessage } from "@/lib/api";
import { CLUSTER } from "@/lib/env";
import { IconAlert, IconExternal } from "./Icons";

export function Skeleton({ className = "" }: { className?: string }) {
  return <div className={`animate-pulse rounded-lg bg-fg/[0.05] ${className}`} aria-hidden />;
}

export function PageHeader({ title, subtitle, eyebrow, children }: { title: string; subtitle?: string; eyebrow?: string; children?: React.ReactNode }) {
  return (
    <div className="mb-10 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        {eyebrow && <p className="qb-eyebrow mb-3">{eyebrow}</p>}
        <h1 className="font-display text-4xl font-semibold tracking-tightest text-fg sm:text-5xl">{title}</h1>
        {subtitle && <p className="mt-3 max-w-2xl text-sm leading-relaxed text-ash">{subtitle}</p>}
      </div>
      {children}
    </div>
  );
}

/** A floating instrument panel over the quantum backdrop. `quiet` drops the fill (hairline only). */
export function Card({ children, className = "", quiet = false, ...rest }: React.HTMLAttributes<HTMLDivElement> & { quiet?: boolean }) {
  return (
    <div className={`${quiet ? "surface-quiet" : "surface"} p-5 sm:p-6 ${className}`} {...rest}>
      {children}
    </div>
  );
}

export function SectionTitle({ children, right }: { children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="mb-4 flex items-center justify-between gap-3">
      <h2 className="qb-eyebrow font-medium">{children}</h2>
      {right}
    </div>
  );
}

/** Big display numeral (prices, scores, totals) with a quiet label; "—" when unknown. */
export function Numeral({ label, value, unit, testId, size = "md" }: { label: string; value: React.ReactNode; unit?: string; testId?: string; size?: "md" | "lg" }) {
  return (
    <div className="min-w-0">
      <p className="qb-eyebrow">{label}</p>
      <p className={`qb-numeral mt-2 truncate font-display font-medium ${size === "lg" ? "text-4xl sm:text-5xl" : "text-2xl sm:text-3xl"}`} data-testid={testId}>
        {value}
        {unit && (
          <>
            {" "}
            <span className="ml-0.5 font-mono text-xs font-normal tracking-normal text-ash">{unit}</span>
          </>
        )}
      </p>
    </div>
  );
}

/** Explicit error / API offline state with retry. */
export function ErrorState({ error, onRetry, compact = false }: { error: unknown; onRetry?: () => void; compact?: boolean }) {
  const offline = error instanceof ApiError && error.offline;
  return (
    <div role="alert" data-testid={offline ? "api-offline" : "error-state"} className={`surface flex items-start gap-3 !ring-fg/40 ${compact ? "!rounded-2xl p-3" : "p-5"}`}>
      <IconAlert className="mt-0.5 h-5 w-5 shrink-0" />
      <div className="min-w-0 flex-1">
        <p className="font-semibold">{offline ? "API offline" : "Couldn't load this"}</p>
        <p className="mt-0.5 break-words text-sm text-ash">
          {offline ? "The AGORAND API isn't reachable right now. No data is shown rather than stale or made-up numbers." : errorMessage(error)}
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
    <div className="surface-quiet px-6 py-12 text-center">
      <p className="font-display text-lg font-medium">{title}</p>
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

/** Quantum Score as a ring: the arc fills 0–100; weak scores get a dashed track. */
export function ScoreRing({ score, size = 40, stroke = 2.5, children, label = true }: { score: number; size?: number; stroke?: number; children?: React.ReactNode; label?: boolean }) {
  const s = Math.max(0, Math.min(100, Math.round(score)));
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const weak = s < 40;
  return (
    <span className="relative inline-grid shrink-0 place-items-center" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="-rotate-90" aria-hidden>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="rgba(237,237,237,0.10)" strokeWidth={stroke} strokeDasharray={weak ? "2 3" : undefined} />
        <circle
          className="qb-ring-arc"
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={s >= 70 ? "#EDEDED" : weak ? "#8A8A8A" : "#BDBDBD"}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={c * (1 - s / 100)}
        />
      </svg>
      {label && <span className="absolute inset-0 grid place-items-center">{children ?? <span className="font-mono text-[11px] font-semibold">{s}</span>}</span>}
    </span>
  );
}

export function ScoreBadge({ score, size = "sm" }: { score: number; size?: "sm" | "lg" }) {
  const lg = size === "lg";
  return (
    <span title="Quantum Score (0–100)" data-testid="score-badge" aria-label={`Quantum Score ${score} of 100`} className="inline-flex">
      <ScoreRing score={score} size={lg ? 72 : 34} stroke={lg ? 3 : 2}>
        <span className={`qb-numeral font-display font-semibold ${lg ? "text-2xl" : "text-[11px]"} ${score < 40 ? "text-ash" : "text-fg"}`}>
          <span className="sr-only">Q</span>
          {score}
        </span>
      </ScoreRing>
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
      <Badge variant="outline" className="qb-superpose qb-shimmer !border-transparent" data-testid="status-superposition">
        <span className="relative flex h-1.5 w-1.5">
          <span className="absolute inset-0 animate-ping rounded-full bg-fg motion-reduce:hidden" />
          <span className="relative h-1.5 w-1.5 rounded-full bg-fg" />
        </span>
        <span className="qb-flicker">Superposition</span>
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
      <p className="qb-eyebrow">{label}</p>
      <p className="mt-1.5 truncate font-mono text-sm text-fg" data-testid={testId}>{value}</p>
    </div>
  );
}

export function Tabs<T extends string>({ value, onChange, items, label }: { value: T; onChange: (v: T) => void; items: { id: T; label: string }[]; label: string }) {
  return (
    <div role="tablist" aria-label={label} className="flex gap-1 overflow-x-auto rounded-full bg-black/30 p-1 ring-1 ring-inset ring-fg/[0.06] backdrop-blur-md [scrollbar-width:none]">
      {items.map((t) => (
        <button
          key={t.id}
          role="tab"
          aria-selected={value === t.id}
          onClick={() => onChange(t.id)}
          className={`min-h-[40px] shrink-0 whitespace-nowrap rounded-full px-4 text-sm transition-colors ${value === t.id ? "bg-fg text-black" : "text-ash hover:bg-fg/[0.05] hover:text-fg"}`}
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
