import type { CloneStatus, QuantumScoreBreakdown } from "./types.js";

export interface ScoreInputs {
  devFundsSealedPct: number;     // 0-1 share of dev allocation + creator fees inside the WOTS vault
  liquidityLockedPct: number;    // 0-1 (curve liquidity counts as locked; migrated LP burned/locked share)
  mintAuthorityRevoked: boolean;
  freezeAuthorityRevoked: boolean;
  cloneStatus: CloneStatus;
  top10HolderPct: number;        // 0-1 excluding curve/vault/pool accounts
  sniperSupplyPct: number;       // 0-1 supply held by wallets that bought in first 2 slots after live
}

const clamp01 = (x: number) => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : 0);

export function computeQuantumScore(i: ScoreInputs): QuantumScoreBreakdown {
  const sealedDevFunds = Math.round(20 * clamp01(i.devFundsSealedPct));
  const lockedLiquidity = Math.round(20 * clamp01(i.liquidityLockedPct));
  const revokedAuthorities = (i.mintAuthorityRevoked ? 10 : 0) + (i.freezeAuthorityRevoked ? 10 : 0);
  const cloneStatus = i.cloneStatus === "copy" ? 0 : i.cloneStatus === "original" ? 15 : 12;
  // <=20% top10 => full marks, >=80% => zero
  const holderConcentration = Math.round(15 * clamp01((0.8 - clamp01(i.top10HolderPct)) / 0.6));
  // 0% snipers => 10, >=20% => 0
  const sniperShare = Math.round(10 * clamp01((0.2 - clamp01(i.sniperSupplyPct)) / 0.2));
  const total = sealedDevFunds + lockedLiquidity + revokedAuthorities + cloneStatus + holderConcentration + sniperShare;
  return { sealedDevFunds, lockedLiquidity, revokedAuthorities, cloneStatus, holderConcentration, sniperShare, total };
}
