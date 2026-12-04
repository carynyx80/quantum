import { revealOffsetSec as sharedRevealOffsetSec, coinIdBytes } from "@qubit/shared";
import { randomBytes, randomUUID } from "node:crypto";
import { Keypair } from "@solana/web3.js";
import { z } from "zod";
import {
  DEFAULT_WINDOW_MAX_SEC, DEFAULT_WINDOW_MIN_SEC, DEV_MAX_ALLOCATION, QUBIT_TIERS, buyQuote, computeQuantumScore, feeOf, initialCurve,
  type CreateLaunchRequest, type CreateLaunchResponse, type LaunchStep, type LaunchStepId,
} from "@qubit/shared";
import type { Ctx } from "../context.js";
import { HttpError, isHex, paperSig, paperSlot, parseLamports, sealString, sha256Hex } from "../lib/util.js";
import { UniqueViolation, type Store } from "../store/store.js";
import type { BatchRec, CoinRec, LaunchRec } from "../store/types.js";
import { buildCreateLaunch, vaultAddress } from "./chain.js";
import { cloneStatusForNew, normalizeName, normalizeTicker } from "./clone.js";
import { curvePatch, refreshScore, toCoin } from "./coins.js";
import { assertNotPaused, effective } from "./guards.js";
import { A, cr, dr, feeLines, post } from "./ledger.js";
import { executeBuy } from "./trading.js";

const ENTANGLE_DURATION_MS = 7 * 86_400_000;
const STEP_IDS: LaunchStepId[] = ["upload", "create_mint", "init_curve", "init_vault", "dev_buy", "finalize"];

export const launchSchema = z.object({
  idempotencyKey: z.string().min(8).max(128),
  name: z.string().trim().min(1).max(32),
  ticker: z.string().trim().min(1).max(10),
  description: z.string().max(1000).default(""),
  imageUrl: z.string().max(500).default(""),
  metadataUri: z.string().max(500).default(""),
  socials: z.object({ x: z.string().max(200).optional(), telegram: z.string().max(200).optional(), website: z.string().max(200).optional() }).default({}),
  devBuyLamports: z.string().regex(/^\d{1,20}$/),
  launchType: z.enum(["standard", "superposition"]),
  windowMinSec: z.number().int().positive().optional(),
  windowMaxSec: z.number().int().positive().optional(),
  seedCommitment: z.string().optional(),
  /** PAPER MODE ONLY (not in the shared contract): the creator's seed hex, sealed at rest until collapse. */
  seed: z.string().optional(),
  wotsPubkeyHash: z.string().refine((s) => isHex(s, 32), "wotsPubkeyHash must be 32-byte hex"),
  entangleWithCoinId: z.string().optional(),
  entangleBps: z.number().int().min(1).max(1000).optional(),
});

/**
 * Reveal moment (must mirror the program): offset = u64_le(sha256("qubit-reveal" || seed)[0..8]) mod (max-min+1);
 * revealAt = windowStart + min + offset seconds. Unknowable without the seed; only sha256(seed) is public.
 */
export function revealOffsetSec(seed: Uint8Array, coinId: string, minSec: number, maxSec: number): number {
  return sharedRevealOffsetSec(seed, coinIdBytes(coinId), minSec, maxSec);
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

async function response(ctx: Ctx, l: LaunchRec, s: Store = ctx.store): Promise<CreateLaunchResponse> {
  const c = await s.getCoin(l.coinId);
  if (!c) throw new HttpError(500, "corrupt", "launch without coin");
  return { launchId: l.id, coin: await toCoin(ctx, c, s), steps: l.steps, unsignedTxs: l.unsignedTxs };
}

export async function getLaunchResponse(ctx: Ctx, id: string): Promise<CreateLaunchResponse | null> {
  const l = await ctx.store.getLaunch(id);
  return l ? response(ctx, l) : null;
}

export async function createLaunch(ctx: Ctx, wallet: string, body: unknown): Promise<CreateLaunchResponse> {
  const req = launchSchema.parse(body) satisfies Partial<CreateLaunchRequest>;
  // Idempotency fast path: same key => same launch, never a second one.
  const prior = await ctx.store.getLaunchByKey(req.idempotencyKey);
  if (prior) {
    if (prior.creator !== wallet) throw new HttpError(409, "idempotency_conflict", "idempotencyKey belongs to another wallet");
    return response(ctx, prior);
  }
  await assertNotPaused(ctx, "launches");
  const eff = await effective(ctx);
  const devBuy = parseLamports(req.devBuyLamports, "devBuyLamports");
  if (devBuy > 0n && buyQuote(initialCurve(), devBuy - feeOf(devBuy)).tokensOut > DEV_MAX_ALLOCATION) {
    throw new HttpError(400, "dev_buy_too_large", "dev buy exceeds max dev allocation (5% of supply)");
  }
  const now = ctx.now();
  const tickerNorm = normalizeTicker(req.ticker);
  if (!tickerNorm) throw new HttpError(400, "bad_ticker", "ticker must contain letters or digits");

  // Superposition parameters
  let seedHex: string | null = null;
  let commitment: string | null = null;
  let minSec = 0;
  let maxSec = 0;
  if (req.launchType === "superposition") {
    minSec = clamp(req.windowMinSec ?? DEFAULT_WINDOW_MIN_SEC, eff.superpositionMinWindowSec, eff.superpositionMaxWindowSec);
    maxSec = clamp(req.windowMaxSec ?? DEFAULT_WINDOW_MAX_SEC, minSec, eff.superpositionMaxWindowSec);
    if (ctx.config.mode === "paper") {
      if (req.seed) {
        if (!isHex(req.seed, 32)) throw new HttpError(400, "bad_seed", "seed must be 32-byte hex");
        seedHex = req.seed.toLowerCase();
        commitment = sha256Hex(Buffer.from(seedHex, "hex"));
        if (req.seedCommitment && req.seedCommitment.toLowerCase() !== commitment) throw new HttpError(400, "bad_commitment", "seedCommitment != sha256(seed)");
      } else {
        // Paper mode without a client seed: the server generates it (commitment published, seed sealed until collapse).
        seedHex = randomBytes(32).toString("hex");
        commitment = sha256Hex(Buffer.from(seedHex, "hex"));
      }
    } else {
      if (!req.seedCommitment || !isHex(req.seedCommitment, 32)) throw new HttpError(400, "bad_commitment", "seedCommitment (sha256 hex) required");
      commitment = req.seedCommitment.toLowerCase();
    }
  }

  const created = await ctx.store.tx(async (s) => {
    const again = await s.getLaunchByKey(req.idempotencyKey);
    if (again) return { launch: again, fresh: false };
    let entangle: CoinRec | null = null;
    if (req.entangleWithCoinId) {
      entangle = await s.getCoin(req.entangleWithCoinId);
      if (!entangle || entangle.hidden || entangle.status !== "live") throw new HttpError(400, "bad_entangle", "entangled coin must exist and be live");
      if (!req.entangleBps) throw new HttpError(400, "bad_entangle", "entangleBps required");
    }
    const coinId = randomUUID();
    const launchId = randomUUID();
    const vault = vaultAddress(ctx, coinId).toBase58();
    const paper = ctx.config.mode === "paper";
    const superposLive = req.launchType === "superposition";
    let mint = paper ? Keypair.generate().publicKey.toBase58() : null;
    let unsignedTxs: string[] = [];
    if (!paper) {
      // Live: Anchor create_token / create_superposition built from the IDL. The program mints dev_alloc
      // tokens straight into the quantum vault; we size it as the tokens devBuyLamports would buy on a fresh curve.
      const devAlloc = devBuy > 0n ? buyQuote(initialCurve(), devBuy - feeOf(devBuy)).tokensOut : 0n;
      const built = await buildCreateLaunch(ctx, {
        creator: wallet, coinId, name: req.name, ticker: req.ticker.replace(/^\$/, ""), uri: req.metadataUri, superposition: superposLive,
        seedCommitment: commitment, windowMin: minSec, windowMax: maxSec, wotsPubkeyHash: req.wotsPubkeyHash.toLowerCase(),
        devAlloc: devAlloc > DEV_MAX_ALLOCATION ? DEV_MAX_ALLOCATION : devAlloc,
      });
      unsignedTxs = built.txs;
      mint = built.mint;
    }
    const cloneStatus = await cloneStatusForNew(ctx, tickerNorm);
    const superpos = req.launchType === "superposition";
    const windowStart = now;
    const coin: CoinRec = {
      id: coinId,
      mint: superpos ? null : mint,
      hiddenMint: superpos ? mint : null,
      name: req.name, ticker: req.ticker.replace(/^\$/, ""), tickerNorm, nameNorm: normalizeName(req.name),
      description: req.description, imageUrl: req.imageUrl, metadataUri: req.metadataUri, socials: req.socials,
      creator: wallet, launchType: req.launchType,
      status: paper ? (superpos ? "superposition" : "live") : "pending",
      createdAt: now,
      liveAt: paper && !superpos ? now : null,
      liveSlot: paper && !superpos ? paperSlot(now) : null,
      revealWindowStart: superpos ? new Date(windowStart.getTime() + minSec * 1000) : null,
      revealWindowEnd: superpos ? new Date(windowStart.getTime() + maxSec * 1000) : null,
      seedCommitment: commitment, revealedSeed: null,
      ...curvePatch(initialCurve()),
      cloneStatus,
      score: computeQuantumScore({ devFundsSealedPct: 1, liquidityLockedPct: 0, mintAuthorityRevoked: false, freezeAuthorityRevoked: false, cloneStatus, top10HolderPct: 0, sniperSupplyPct: 0 }),
      entangledWith: entangle?.id ?? null,
      hidden: false, flagged: false,
      // paper simulates the program's finalize step, which revokes both authorities
      mintAuthorityRevoked: paper, freezeAuthorityRevoked: paper,
      devTokens: 0n,
    };
    const steps: LaunchStep[] = STEP_IDS.map((id) => ({
      id, status: id === "upload" || paper ? "done" : "idle",
      signature: paper && id !== "upload" ? paperSig("launch", launchId, id) : null, error: null,
    }));
    const launch: LaunchRec = { id: launchId, idempotencyKey: req.idempotencyKey, coinId, creator: wallet, steps, unsignedTxs, createdAt: now };
    await s.insertCoin(coin);
    await s.insertLaunch(launch);
    await s.insertVault({
      coinId, address: vault, owner: wallet, tokenBalance: 0n, solBalance: 0n, sealedLamports: 0n,
      timelockSec: eff.vaultTimelockSec, wotsPubkeyHash: req.wotsPubkeyHash.toLowerCase(), nonce: 0,
    });
    if (entangle && req.entangleBps) {
      await s.insertPair({ id: randomUUID(), coinA: coinId, coinB: entangle.id, bps: req.entangleBps, endsAt: new Date(now.getTime() + ENTANGLE_DURATION_MS), totalRouted: 0n });
    }
    if (superpos) {
      const maxEarly = QUBIT_TIERS[QUBIT_TIERS.length - 1]?.earlyAccessSec ?? 0;
      const revealAt = new Date(windowStart.getTime() + (seedHex ? revealOffsetSec(Buffer.from(seedHex, "hex"), coinId, minSec, maxSec) : maxSec) * 1000);
      const batch: BatchRec = {
        coinId, windowStart, windowEnd: new Date(windowStart.getTime() + maxSec * 1000), revealAt,
        seedEnc: seedHex ? sealString(seedHex, ctx.config.sessionSecret) : null,
        perWalletCap: eff.perWalletCommitCapLamports,
        earlyAccessUntil: ctx.config.tokenMint ? new Date(Math.min(windowStart.getTime() + maxEarly * 1000, windowStart.getTime() + minSec * 1000)) : null,
        paused: false, collapsedAt: null, clearingPriceSol: null, totalCommitted: 0n, commitCount: 0,
      };
      await s.insertBatch(batch);
    }
    if (paper) {
      const fee = eff.launchFeeLamports;
      await post(s, `launchfee:${launchId}`, [cr(A.user(wallet), fee, "launch fee"), ...feeLines(ctx, fee)], now);
      if (devBuy > 0n) {
        if (superpos) {
          // dev buy joins the batch like everyone else (same clearing price); tokens go to the vault at collapse
          await s.insertCommit({ id: randomUUID(), coinId, wallet, lamports: devBuy, idempotencyKey: devCommitKey(req.idempotencyKey), signature: paperSig("commit", launchId, "dev"), filledTokens: null, refundLamports: null, createdAt: now });
          await s.updateBatch(coinId, { totalCommitted: devBuy, commitCount: 1 });
          await post(s, `commit:${devCommitKey(req.idempotencyKey)}`, [cr(A.user(wallet), devBuy, "dev commit"), dr(A.batch(coinId), devBuy)], now);
        } else {
          const t = await executeBuy(ctx, s, coinId, wallet, devBuy, { signature: paperSig("launch", launchId, "dev_buy"), source: "dev_buy", at: now, creditHolder: false });
          if (t) {
            const v = await s.getVault(coinId);
            await s.updateVault(coinId, { tokenBalance: (v?.tokenBalance ?? 0n) + t.tokenAmount, sealedLamports: (v?.sealedLamports ?? 0n) + t.solLamports });
            await s.updateCoin(coinId, { devTokens: t.tokenAmount });
          }
        }
      }
      await refreshScore(ctx, coinId, s);
    }
    return { launch, fresh: true };
  }).catch(async (e: unknown) => {
    if (e instanceof UniqueViolation) {
      const l = await ctx.store.getLaunchByKey(req.idempotencyKey);
      if (l) return { launch: l, fresh: false };
    }
    throw e;
  });
  if (created.launch.creator !== wallet) throw new HttpError(409, "idempotency_conflict", "idempotencyKey belongs to another wallet");
  const res = await response(ctx, created.launch);
  if (created.fresh) {
    await ctx.store.addKnownWallet(wallet);
    ctx.hub.broadcast({ type: "coin.created", coin: res.coin });
  }
  return res;
}

export const devCommitKey = (launchKey: string) => `${launchKey}:devbuy`;

/** Live mode: record a user-signed step after verifying it is finalized on-chain. */
export async function confirmLaunchStep(ctx: Ctx, wallet: string, launchId: string, body: unknown): Promise<CreateLaunchResponse> {
  const { step, signature } = z.object({ step: z.enum(["create_mint", "init_curve", "init_vault", "dev_buy", "finalize"]), signature: z.string().min(32).max(100) }).parse(body);
  const l = await ctx.store.getLaunch(launchId);
  if (!l) throw new HttpError(404, "not_found", "launch not found");
  if (l.creator !== wallet) throw new HttpError(403, "forbidden", "not your launch");
  if (ctx.config.mode === "paper") return response(ctx, l); // paper steps are already simulated
  if (signature.startsWith("paper_")) throw new HttpError(400, "bad_signature", "paper signature in live mode");
  let ok = false;
  try { ok = await ctx.rpc.allFinalized([signature]); } catch { throw new HttpError(503, "rpc_unavailable", "RPC unavailable"); }
  if (!ok) throw new HttpError(409, "not_finalized", "signature not finalized (or failed)");
  const steps = l.steps.map((st) => (st.id === step ? { ...st, status: "done" as const, signature, error: null } : st));
  const updated = await ctx.store.updateLaunch(launchId, { steps });
  if (step === "finalize") {
    const c = await ctx.store.getCoin(l.coinId);
    if (c && c.status === "pending") {
      const now = ctx.now();
      await ctx.store.updateCoin(c.id, c.launchType === "superposition" ? { status: "superposition" } : { status: "live", liveAt: now, liveSlot: null });
      await refreshScore(ctx, c.id);
    }
  }
  const res = await response(ctx, updated);
  ctx.hub.broadcast({ type: "coin.updated", coin: res.coin });
  return res;
}
