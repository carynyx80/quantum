import { LAMPORTS_PER_SOL, TOKEN_DECIMALS } from "@qubit/shared";

/** Parse an integer string/bigint safely. Returns null for invalid input. */
export function toBigInt(v: string | bigint | number | null | undefined): bigint | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "bigint") return v;
  if (typeof v === "number") return Number.isFinite(v) && Number.isInteger(v) ? BigInt(v) : null;
  const s = v.trim();
  if (!/^-?\d+$/.test(s)) return null;
  return BigInt(s);
}

/** Format integer base units with `decimals` into a decimal string (no float math). */
export function formatUnits(v: string | bigint | null | undefined, decimals: number, maxFrac = 4): string {
  const n = toBigInt(v ?? null);
  if (n === null) return "—";
  const neg = n < 0n;
  const abs = neg ? -n : n;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  let frac = (abs % base).toString().padStart(decimals, "0").slice(0, maxFrac).replace(/0+$/, "");
  if (maxFrac === 0) frac = "";
  const wholeStr = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}${wholeStr}${frac ? `.${frac}` : ""}`;
}

export const lamportsToSol = (v: string | bigint | null | undefined, maxFrac = 4) => formatUnits(v, 9, maxFrac);
export const formatTokens = (v: string | bigint | null | undefined, maxFrac = 2) => formatUnits(v, TOKEN_DECIMALS, maxFrac);

/**
 * Parse a user-entered decimal string into integer base units. Never uses floats.
 * Returns null if invalid or has more fractional digits than `decimals`.
 */
export function parseUnits(input: string, decimals: number): bigint | null {
  const s = input.trim().replace(/,/g, "");
  if (!/^\d*(\.\d*)?$/.test(s) || s === "" || s === ".") return null;
  const [w = "", f = ""] = s.split(".");
  if (f.length > decimals) return null;
  return BigInt(w || "0") * 10n ** BigInt(decimals) + BigInt((f + "0".repeat(decimals)).slice(0, decimals) || "0");
}

export const solToLamports = (input: string) => parseUnits(input, 9);
export const tokensToBase = (input: string) => parseUnits(input, TOKEN_DECIMALS);
export { LAMPORTS_PER_SOL };

/** Display-only formatting of decimal price strings from the API. */
export function formatPrice(p: string | null | undefined): string {
  if (p === null || p === undefined || p === "") return "—";
  const n = Number(p);
  if (!Number.isFinite(n)) return "—";
  if (n === 0) return "0";
  if (n < 0.000001) return n.toExponential(3);
  if (n < 1) return n.toPrecision(4);
  return n.toLocaleString("en-US", { maximumFractionDigits: 4 });
}

/** Decimal SOL strings (e.g. marketCapSol) for display. */
export function formatSolDecimal(p: string | null | undefined): string {
  if (p === null || p === undefined || p === "") return "—";
  const n = Number(p);
  if (!Number.isFinite(n)) return "—";
  return n.toLocaleString("en-US", { maximumFractionDigits: n < 10 ? 4 : 2 });
}

export const shortAddr = (a: string | null | undefined, n = 4) => (a ? `${a.slice(0, n)}…${a.slice(-n)}` : "—");

export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (x: number) => x.toString().padStart(2, "0");
  return h > 0 ? `${h}h ${pad(m)}m ${pad(s)}s` : `${pad(m)}:${pad(s)}`;
}

export function formatMinutes(sec: number): string {
  if (sec % 3600 === 0 && sec >= 3600) return `${sec / 3600}h`;
  if (sec % 60 === 0) return `${sec / 60}m`;
  return `${sec}s`;
}

export function timeAgo(iso: string, now = Date.now()): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) return "—";
  const s = Math.max(0, Math.floor((now - t) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export const bpsToPct = (bps: number, digits = 2) => `${Number((bps / 100).toFixed(digits))}%`;
