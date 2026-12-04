import { CURVE_TOKEN_SUPPLY, TRADE_FEE_BPS, VIRTUAL_SOL_RESERVES, VIRTUAL_TOKEN_RESERVES } from "./constants.js";

/** Constant-product bonding curve with virtual reserves. Mirrors programs/qubit exactly. */
export interface CurveState {
  virtualSol: bigint;
  virtualToken: bigint;
  realSol: bigint;
  realToken: bigint; // tokens remaining for sale on the curve
  complete: boolean;
}

export const initialCurve = (): CurveState => ({
  virtualSol: VIRTUAL_SOL_RESERVES,
  virtualToken: VIRTUAL_TOKEN_RESERVES,
  realSol: 0n,
  realToken: CURVE_TOKEN_SUPPLY,
  complete: false,
});

export const feeOf = (lamports: bigint, bps = TRADE_FEE_BPS) => (lamports * BigInt(bps)) / 10_000n;

/** tokens out for `solIn` lamports (after fee is removed by caller). Capped at realToken. */
export function buyQuote(c: CurveState, solIn: bigint): { tokensOut: bigint; solUsed: bigint } {
  if (solIn <= 0n || c.complete) return { tokensOut: 0n, solUsed: 0n };
  const k = c.virtualSol * c.virtualToken;
  let tokensOut = c.virtualToken - k / (c.virtualSol + solIn);
  let solUsed = solIn;
  if (tokensOut >= c.realToken) {
    tokensOut = c.realToken;
    // sol required to buy exactly the remaining tokens (ceil)
    const newVt = c.virtualToken - tokensOut;
    solUsed = (k + newVt - 1n) / newVt - c.virtualSol;
  }
  return { tokensOut, solUsed };
}

export function sellQuote(c: CurveState, tokensIn: bigint): bigint {
  if (tokensIn <= 0n || c.complete) return 0n;
  const k = c.virtualSol * c.virtualToken;
  const solOut = c.virtualSol - k / (c.virtualToken + tokensIn);
  return solOut > c.realSol ? c.realSol : solOut;
}

export function applyBuy(c: CurveState, solIn: bigint): { state: CurveState; tokensOut: bigint; solUsed: bigint } {
  const { tokensOut, solUsed } = buyQuote(c, solIn);
  const realToken = c.realToken - tokensOut;
  return {
    tokensOut, solUsed,
    state: {
      virtualSol: c.virtualSol + solUsed, virtualToken: c.virtualToken - tokensOut,
      realSol: c.realSol + solUsed, realToken, complete: realToken === 0n,
    },
  };
}

export function applySell(c: CurveState, tokensIn: bigint): { state: CurveState; solOut: bigint } {
  const solOut = sellQuote(c, tokensIn);
  return {
    solOut,
    state: { ...c, virtualSol: c.virtualSol - solOut, virtualToken: c.virtualToken + tokensIn, realSol: c.realSol - solOut, realToken: c.realToken + tokensIn },
  };
}

/** spot price in SOL per whole token (decimals 9 vs 6) */
export const spotPriceSol = (c: CurveState): number =>
  Number(c.virtualSol) / 1e9 / (Number(c.virtualToken) / 1e6);

export const progressBps = (c: CurveState): number =>
  Number(((CURVE_TOKEN_SUPPLY - c.realToken) * 10_000n) / CURVE_TOKEN_SUPPLY);

export const priceImpactBps = (c: CurveState, solIn: bigint): number => {
  const before = spotPriceSol(c);
  const after = spotPriceSol(applyBuy(c, solIn).state);
  return before === 0 ? 0 : Math.round(((after - before) / before) * 10_000);
};

/**
 * Superposition clearing: every committed lamport is aggregated into ONE buy against
 * the fresh curve; each committer receives tokens pro-rata. Everyone pays the same
 * average price = totalSol / totalTokens. Refunds (if curve sells out) are pro-rata too.
 */
export function clearBatch(commits: { id: string; lamports: bigint }[], c: CurveState = initialCurve()) {
  const total = commits.reduce((a, x) => a + x.lamports, 0n);
  const { tokensOut, solUsed, state } = applyBuy(c, total);
  const fills = commits.map((x) => {
    const tokens = total === 0n ? 0n : (tokensOut * x.lamports) / total;
    const used = total === 0n ? 0n : (solUsed * x.lamports) / total;
    return { id: x.id, tokens, refundLamports: x.lamports - used };
  });
  const clearingPriceSol = tokensOut === 0n ? 0 : Number(solUsed) / 1e9 / (Number(tokensOut) / 1e6);
  return { totalLamports: total, tokensOut, solUsed, clearingPriceSol, fills, state };
}
