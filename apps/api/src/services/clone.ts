import { z } from "zod";
import type { CloneCheckResult, CloneRankEntry } from "@qubit/shared";
import type { Ctx } from "../context.js";
import type { CoinRec } from "../store/types.js";
import { toCoin } from "./coins.js";

/** Basic homoglyph fold (Cyrillic/Greek look-alikes -> Latin). */
const HOMOGLYPHS: Record<string, string> = {
  а: "a", е: "e", о: "o", р: "p", с: "c", у: "y", х: "x", і: "i", ј: "j", ѕ: "s", ԁ: "d", һ: "h", ӏ: "l", к: "k", м: "m", т: "t", в: "b", н: "h",
  α: "a", β: "b", ε: "e", ι: "i", κ: "k", ν: "v", ο: "o", ρ: "p", τ: "t", υ: "u", χ: "x", ϲ: "c", ɡ: "g", ı: "i",
};

/** Normalization: NFKC (fullwidth etc.) -> lowercase -> strip diacritics -> homoglyph fold -> keep [a-z0-9]. Strips $ and spaces. */
export function normalizeTicker(s: string): string {
  const base = s.normalize("NFKC").toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  let out = "";
  for (const ch of base) out += HOMOGLYPHS[ch] ?? ch;
  return out.replace(/[^a-z0-9]/g, "");
}
export const normalizeName = normalizeTicker;

const dexZ = z.object({
  pairs: z.array(z.object({
    chainId: z.string(),
    pairAddress: z.string().optional(),
    baseToken: z.object({ address: z.string(), name: z.string(), symbol: z.string() }),
    quoteToken: z.object({ symbol: z.string() }).optional(),
    liquidity: z.object({ quote: z.number().optional() }).partial().optional(),
    pairCreatedAt: z.number().optional(),
  }).passthrough()).nullable().optional(),
});

const cache = new Map<string, { at: number; entries: CloneRankEntry[] }>();
export const _clearDexCache = () => cache.clear();

/** DexScreener search; returns null when the source is unavailable (never pretend). */
export async function dexscreenerSearch(ctx: Ctx, tickerNorm: string, nameNorm: string, query: string, timeoutMs = 2500): Promise<CloneRankEntry[] | null> {
  const key = `${tickerNorm}|${nameNorm}`;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 60_000) return hit.entries;
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const res = await ctx.fetch(`https://api.dexscreener.com/latest/dex/search?q=${encodeURIComponent(query)}`, { signal: ac.signal });
    if (!res.ok) return null;
    const parsed = dexZ.safeParse(await res.json());
    if (!parsed.success) return null;
    const seen = new Set<string>();
    const entries: CloneRankEntry[] = [];
    for (const p of parsed.data.pairs ?? []) {
      if (p.chainId !== "solana") continue;
      const tn = normalizeTicker(p.baseToken.symbol);
      const nn = normalizeName(p.baseToken.name);
      if (tn !== tickerNorm && nn !== nameNorm) continue;
      if (seen.has(p.baseToken.address)) continue;
      seen.add(p.baseToken.address);
      entries.push({
        coinId: p.baseToken.address,
        mint: p.baseToken.address,
        name: p.baseToken.name,
        ticker: p.baseToken.symbol,
        createdAt: new Date(p.pairCreatedAt ?? 0).toISOString(),
        liquiditySol: p.quoteToken?.symbol === "SOL" && p.liquidity?.quote !== undefined ? String(p.liquidity.quote) : null,
        holders: null, // DexScreener does not provide holder counts
        cloneStatus: "unique",
        source: "dexscreener",
      });
    }
    cache.set(key, { at: Date.now(), entries });
    return entries;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

async function qubitEntries(ctx: Ctx, coins: CoinRec[]): Promise<CloneRankEntry[]> {
  return Promise.all(coins.map(async (c) => {
    const coin = await toCoin(ctx, c);
    return {
      coinId: c.id, mint: coin.mint, name: c.name, ticker: c.ticker, createdAt: c.createdAt.toISOString(),
      liquiditySol: coin.priceSol === null ? null : String(Number(c.realSol) / 1e9),
      holders: coin.holders, cloneStatus: c.cloneStatus, source: "qubit" as const,
    };
  }));
}

/** Rank: oldest first, then liquidity desc, then holders desc. */
export function rank(entries: CloneRankEntry[]): CloneRankEntry[] {
  return [...entries].sort((a, b) =>
    Date.parse(a.createdAt) - Date.parse(b.createdAt) ||
    Number(b.liquiditySol ?? -1) - Number(a.liquiditySol ?? -1) ||
    (b.holders ?? -1) - (a.holders ?? -1));
}

export async function cloneCheck(ctx: Ctx, ticker: string, name: string): Promise<CloneCheckResult> {
  const tickerNorm = normalizeTicker(ticker);
  const nameNorm = name ? normalizeName(name) : "\u0000none";
  const coins = tickerNorm ? await ctx.store.listCoins({ tickerNorm, nameNorm, includeHidden: true }) : [];
  const q = await qubitEntries(ctx, coins);
  const dex = tickerNorm ? await dexscreenerSearch(ctx, tickerNorm, nameNorm, ticker.replace(/\$/g, "").trim() || name) : [];
  return {
    ticker,
    name,
    // QUBIT rule: the first launch of a ticker is the original; any later launch is a copy.
    isCopy: coins.some((c) => c.tickerNorm === tickerNorm),
    matches: rank([...q, ...(dex ?? [])]),
    dexscreenerAvailable: dex !== null,
  };
}

/** clone status for a NEW launch of this ticker */
export async function cloneStatusForNew(ctx: Ctx, tickerNorm: string): Promise<"original" | "copy"> {
  const existing = await ctx.store.listCoins({ tickerNorm, includeHidden: true });
  return existing.some((c) => c.tickerNorm === tickerNorm && c.status !== "failed") ? "copy" : "original";
}
