export const AUDITED = process.env.NEXT_PUBLIC_AUDITED === "true";

export function BetaBadge({ className = "" }: { className?: string }) {
  if (AUDITED) return null;
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border border-fg/15 px-2.5 py-1 text-[11px] font-medium uppercase tracking-[0.14em] text-ash-light ${className}`}
    >
      <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-ash" />
      Beta, unaudited
    </span>
  );
}
