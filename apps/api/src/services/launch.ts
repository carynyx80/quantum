import { randomBytes, randomUUID } from "node:crypto";
import { Keypair } from "@solana/web3.js";
import { z } from "zod";
import {
  DEFAULT_WINDOW_MAX_SEC, DEFAULT_WINDOW_MIN_SEC, DEV_MAX_ALLOCATION, QUBIT_TIERS, TOKEN_TOTAL_SUPPLY, buyQuote, coinIdBytes, computeQuantumScore,
  feeOf, initialCurve, revealOffsetSec as sharedRevealOffsetSec, type CreateLaunchRequest, type CreateLaunchResponse, type Intent, type LaunchStep, type LaunchStepId,
} from "@qubit/shared";
import type { Ctx } from "../context.js";
import { KeyedMutex } from "../lib/mutex.js";
import { HttpError, isHex, openString, paperSig, paperSlot, parseLamports, sealString, sha256Hex } from "../lib/util.js";
import { UniqueViolation, type Store } from "../store/store.js";
import type { BatchRec, CoinRec, IntentRec, LaunchRec } from "../store/types.js";
import { cloneStatusForNew, normalizeName, normalizeTicker } from "./clone.js";
import { curvePatch, publishCoin, refreshScore, toCoin } from "./coins.js";
import { assertNotPaused, effective } from "./guards.js";
import { assertLiveIntake, confirmIntent, newIntentRec, registerSettler, toIntent, type SettleResult } from "./intents.js";
import { A, cr, dr, feeLines, post } from "./ledger.js";
import {
  companyKey, createMintIxs, custodyId, metadataAndSupplyIxs, metadataPda, minLaunchCostLamports, mintAddressFor, mintSeed, pk, revokeIxs,
} from "./solana.js";
import { executeBuy } from "./trading.js";
import { shieldCustody } from "./privacy.js";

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
  /** optional creator seed hex; otherwise the server generates it. Sealed at rest until collapse. */
  seed: z.string().optional(),
  wotsPubkeyHash: z.string().refine((s) => isHex(s, 32), "wotsPubkeyHash must be 32-byte hex"),
  entangleWithCoinId: z.string().optional(),
  entangleBps: z.number().int().min(1).max(1000).optional(),
});

/** Reveal offset: shared revealOffsetSec(seed, coinIdBytes(coinId), min, max). Unknowable without the sealed seed. */
export function revealOffsetSec(seed: Uint8Array, coinId: string, minSec: number, maxSec: number): number {
  return sharedRevealOffsetSec(seed, coinIdBytes(coinId), minSec, maxSec);
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export type LaunchResponse = CreateLaunchResponse & { intent?: Intent };

async function response(ctx: Ctx, l: LaunchRec, s: Store = ctx.store): Promise<LaunchResponse> {
  const c = await s.getCoin(l.coinId);
  if (!c) throw new HttpError(500, "corrupt", "launch without coin");
  let unsignedTxs = l.unsignedTxs;
  let intent: Intent | undefined;
  if (ctx.config.mode === "live" && l.intentId) {
    const r = await s.getIntent(l.intentId);
    if (r) {
      // live: the client pays launch fee + dev buy as ONE confidential transfer (intent.payAmount SOL -> intent.payTo);
      // the server never builds the payment tx
      intent = toIntent(r, ctx.privacy.companyShieldedAddress);
      unsignedTxs = [];
    }
  }
  return { launchId: l.id, coin: await toCoin(ctx, c, s), steps: l.steps, unsignedTxs, ...(intent ? { intent } : {}) };
}

export async function getLaunchResponse(ctx: Ctx, id: string): Promise<LaunchResponse | null> {
  const l = await ctx.store.getLaunch(id);
  return l ? response(ctx, l) : null;
}

export async function createLaunch(ctx: Ctx, wallet: string, body: unknown): Promise<LaunchResponse> {
  const req = launchSchema.parse(body) satisfies Partial<CreateLaunchRequest>;
  // Idempotency fast path: same key => same launch, never a second one.
  const prior = await ctx.store.getLaunchByKey(req.idempotencyKey);
  if (prior) {
    if (prior.creator !== wallet) throw new HttpError(409, "idempotency_conflict", "idempotencyKey belongs to another wallet");
    return response(ctx, prior);
  }
  await assertNotPaused(ctx, "launches");
  const live = ctx.config.mode === "live";
  if (live) {
    pk(wallet);
    await assertLiveIntake(ctx, wallet);
    if (Buffer.byteLength(req.metadataUri, "utf8") > 200) throw new HttpError(400, "bad_uri", "metadataUri must be <= 200 bytes (Metaplex limit)");
  }
  const eff = await effective(ctx);
  const devBuy = parseLamports(req.devBuyLamports, "devBuyLamports");
  if (devBuy > 0n && buyQuote(initialCurve(), devBuy - feeOf(devBuy)).tokensOut > DEV_MAX_ALLOCATION) {
    throw new HttpError(400, "dev_buy_too_large", "dev buy exceeds max dev allocation (5% of supply)");
  }
  const now = ctx.now();
  const tickerNorm = normalizeTicker(req.ticker);
  if (!tickerNorm) throw new HttpError(400, "bad_ticker", "ticker must contain letters or digits");

  // Superposition parameters: the server holds the seed sealed until collapse; sha256(seed) is public.
  let seedHex: string | null = null;
  let commitment: string | null = null;
  let minSec = 0;
  let maxSec = 0;
  if (req.launchType === "superposition") {
    minSec = clamp(req.windowMinSec ?? DEFAULT_WINDOW_MIN_SEC, eff.superpositionMinWindowSec, eff.superpositionMaxWindowSec);
    maxSec = clamp(req.windowMaxSec ?? DEFAULT_WINDOW_MAX_SEC, minSec, eff.superpositionMaxWindowSec);
    if (req.seed) {
      if (!isHex(req.seed, 32)) throw new HttpError(400, "bad_seed", "seed must be 32-byte hex");
      seedHex = req.seed.toLowerCase();
      commitment = sha256Hex(Buffer.from(seedHex, "hex"));
      if (req.seedCommitment && req.seedCommitment.toLowerCase() !== commitment) throw new HttpError(400, "bad_commitment", "seedCommitment != sha256(seed)");
    } else {
      seedHex = randomBytes(32).toString("hex");
      commitment = sha256Hex(Buffer.from(seedHex, "hex"));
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
    const paper = !live;
    const superpos = req.launchType === "superposition";
    // paper: simulated mint now. live: the mint does not exist until the company wallet creates it after payment.
    const paperMint = paper ? Keypair.generate().publicKey.toBase58() : null;
    const cloneStatus = await cloneStatusForNew(ctx, tickerNorm);
    const windowStart = now;
    const coin: CoinRec = {
      id: coinId,
      mint: superpos ? null : paperMint,
      hiddenMint: superpos ? paperMint : null,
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
      // paper simulates the revocation; live sets these only after the finalized setAuthority tx
      mintAuthorityRevoked: paper, freezeAuthorityRevoked: paper,
      devTokens: 0n,
    };
    const steps: LaunchStep[] = STEP_IDS.map((id) => ({
      id, status: id === "upload" || paper ? "done" : "idle",
      signature: paper && id !== "upload" ? paperSig("launch", launchId, id) : null, error: null,
    }));
    let intent: IntentRec | null = null;
    if (live) {
      intent = newIntentRec(ctx, {
        kind: "launch", wallet, coinId, payAmount: eff.launchFeeLamports + devBuy, payAsset: "sol", minOut: null,
        idempotencyKey: `launch:${req.idempotencyKey}`,
        meta: { launchId, devBuyLamports: devBuy.toString(), launchFeeLamports: eff.launchFeeLamports.toString() },
      }, now);
    }
    const launch: LaunchRec = { id: launchId, idempotencyKey: req.idempotencyKey, coinId, creator: wallet, steps, unsignedTxs: [], intentId: intent?.id ?? null, createdAt: now };
    await s.insertCoin(coin);
    await s.insertLaunch(launch);
    if (intent) await s.insertIntent(intent);
    await s.insertVault({
      coinId, address: custodyId(coinId), owner: wallet, tokenBalance: 0n, solBalance: 0n, sealedLamports: 0n,
      timelockSec: eff.vaultTimelockSec, wotsPubkeyHash: req.wotsPubkeyHash.toLowerCase(), nonce: 0,
    });
    if (entangle && req.entangleBps) {
      await s.insertPair({ id: randomUUID(), coinA: coinId, coinB: entangle.id, bps: req.entangleBps, endsAt: new Date(now.getTime() + ENTANGLE_DURATION_MS), totalRouted: 0n });
    }
    if (superpos) await s.insertBatch(makeBatch(ctx, coinId, windowStart, minSec, maxSec, seedHex, eff.perWalletCommitCapLamports));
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

function makeBatch(ctx: Ctx, coinId: string, windowStart: Date, minSec: number, maxSec: number, seedHex: string | null, cap: bigint): BatchRec {
  const maxEarly = QUBIT_TIERS[QUBIT_TIERS.length - 1]?.earlyAccessSec ?? 0;
  const revealAt = new Date(windowStart.getTime() + (seedHex ? revealOffsetSec(Buffer.from(seedHex, "hex"), coinId, minSec, maxSec) : maxSec) * 1000);
  return {
    coinId, windowStart, windowEnd: new Date(windowStart.getTime() + maxSec * 1000), revealAt,
    seedEnc: seedHex ? sealString(seedHex, ctx.config.sessionSecret) : null,
    perWalletCap: cap,
    earlyAccessUntil: ctx.config.tokenMint ? new Date(Math.min(windowStart.getTime() + maxEarly * 1000, windowStart.getTime() + minSec * 1000)) : null,
    paused: false, collapsedAt: null, clearingPriceSol: null, totalCommitted: 0n, commitCount: 0,
  };
}

export const devCommitKey = (launchKey: string) => `${launchKey}:devbuy`;

const setStep = (steps: LaunchStep[], id: LaunchStepId, patch: Partial<LaunchStep>): LaunchStep[] => steps.map((st) => (st.id === id ? { ...st, ...patch } : st));

/**
 * POST /v1/launches/:id/confirm {step, signature}.
 * Paper: no-op (already simulated). Live: only step "finalize" is user-driven — `signature` is the launch-fee
 * payment tx; it is verified at FINALIZED (409 not_finalized until then). The company wallet then creates the
 * coin asynchronously; progress streams as coin.updated and in `steps`.
 */
export async function confirmLaunchStep(ctx: Ctx, wallet: string, launchId: string, body: unknown): Promise<LaunchResponse> {
  const { step, signature } = z.object({ step: z.enum(["create_mint", "init_curve", "init_vault", "dev_buy", "finalize"]), signature: z.string().min(32).max(100) }).parse(body);
  const l = await ctx.store.getLaunch(launchId);
  if (!l) throw new HttpError(404, "not_found", "launch not found");
  if (l.creator !== wallet) throw new HttpError(403, "forbidden", "not your launch");
  if (ctx.config.mode === "paper") return response(ctx, l);
  if (step !== "finalize") throw new HttpError(400, "company_step", "in custodial mode only the 'finalize' (payment) step is confirmed by the user");
  if (signature.startsWith("paper_")) throw new HttpError(400, "bad_signature", "paper signature in live mode");
  if (!l.intentId) throw new HttpError(409, "no_intent", "launch has no payment intent");
  await confirmIntent(ctx, l.intentId, signature, { wallet, source: "user" });
  return response(ctx, (await ctx.store.getLaunch(launchId)) ?? l);
}

/** live launch settlement: launch fee (+ dev buy SOL) verified in the company wallet */
async function settleLaunch(ctx: Ctx, s: Store, r: IntentRec, at: Date): Promise<SettleResult> {
  const coin = await s.getCoin(r.coinId);
  const l = r.meta.launchId ? await s.getLaunch(r.meta.launchId) : await s.getLaunchByCoin(r.coinId);
  if (!coin || !l) throw new Error("launch intent without coin/launch");
  if (coin.status !== "pending" && coin.status !== "failed") return { status: "settled", payouts: [] };
  const fee = BigInt(r.meta.launchFeeLamports ?? "0");
  const devBuy = BigInt(r.meta.devBuyLamports ?? "0");
  const cost = minLaunchCostLamports() < fee ? minLaunchCostLamports() : fee;
  const superpos = coin.launchType === "superposition";
  await post(s, `launchfee:${l.id}`, [
    cr(A.user(r.wallet), fee + devBuy, "launch payment"), dr(A.ops, cost, "on-chain launch costs"), ...feeLines(ctx, fee - cost),
    dr(superpos ? A.batch(coin.id) : A.launchEscrow(coin.id), devBuy, "dev buy"),
  ], at);
  let steps = setStep(l.steps, "finalize", { status: "done", signature: r.paymentSignature, error: null });
  if (superpos) {
    // the window starts when the launch is paid; the mint is created only at collapse
    const b = await s.getBatch(coin.id);
    if (b) {
      const minSec = coin.revealWindowStart ? Math.round((coin.revealWindowStart.getTime() - b.windowStart.getTime()) / 1000) : 0;
      const maxSec = Math.round((b.windowEnd.getTime() - b.windowStart.getTime()) / 1000);
      const seedHex = b.seedEnc ? openString(b.seedEnc, ctx.config.sessionSecret) : null;
      const nb = makeBatch(ctx, coin.id, at, minSec, maxSec, seedHex, b.perWalletCap);
      await s.updateBatch(coin.id, { windowStart: nb.windowStart, windowEnd: nb.windowEnd, revealAt: nb.revealAt, earlyAccessUntil: nb.earlyAccessUntil });
      await s.updateCoin(coin.id, { status: "superposition", revealWindowStart: new Date(at.getTime() + minSec * 1000), revealWindowEnd: nb.windowEnd });
      if (devBuy > 0n) {
        await s.insertCommit({ id: `${r.id}:dev`, coinId: coin.id, wallet: r.wallet, lamports: devBuy, idempotencyKey: devCommitKey(l.idempotencyKey), signature: r.paymentSignature, filledTokens: null, refundLamports: null, createdAt: at });
        await s.updateBatch(coin.id, { totalCommitted: nb.totalCommitted + devBuy, commitCount: 1 });
      }
      steps = setStep(steps, "dev_buy", { status: "done", signature: r.paymentSignature, error: null });
    }
  } else if (coin.status === "failed") {
    await s.updateCoin(coin.id, { status: "pending" }); // paid in time but swept: revive
  }
  await s.updateLaunch(l.id, { steps });
  return {
    status: "settled", payouts: [],
    after: async () => {
      await publishCoin(ctx, coin.id);
      if (!superpos) ctx.track(runLaunchPipeline(ctx, coin.id).catch((e: unknown) => ctx.log.error({ err: e, coinId: coin.id }, "launch pipeline failed (will retry)")));
    },
  };
}
registerSettler("launch", settleLaunch);

const pipelineLocks = new KeyedMutex();

/**
 * Company-side coin creation (live, standard launch), resumable and idempotent:
 * create mint -> metadata + fixed supply -> revoke authorities (each FINALIZED) -> dev buy into custody -> live.
 */
export async function runLaunchPipeline(ctx: Ctx, coinId: string): Promise<void> {
  return pipelineLocks.run(coinId, async () => {
    const c0 = await ctx.store.getCoin(coinId);
    if (!c0 || c0.status !== "pending" || c0.launchType !== "standard") return;
    const mint = await ensureMintLive(ctx, coinId);
    const now = ctx.now();
    await ctx.store.tx(async (s) => {
      const c = await s.getCoin(coinId);
      const l = await s.getLaunchByCoin(coinId);
      if (!c || !l || c.status !== "pending") return;
      const intent = l.intentId ? await s.getIntent(l.intentId) : null;
      await s.updateCoin(coinId, { status: "live", mint, hiddenMint: null, liveAt: now, liveSlot: paperSlot(now), mintAuthorityRevoked: true, freezeAuthorityRevoked: true });
      const devBuy = BigInt(intent?.meta.devBuyLamports ?? "0");
      if (devBuy > 0n) {
        // dev allocation bought on the fresh curve, held in company custody (vault ledger)
        const t = await executeBuy(ctx, s, coinId, c.creator, devBuy, {
          signature: `devbuy:${intent?.paymentSignature ?? l.id}`, source: "dev_buy", at: now, creditHolder: false, ledgerPayer: A.launchEscrow(coinId),
        });
        if (t) {
          const v = await s.getVault(coinId);
          await s.updateVault(coinId, { tokenBalance: (v?.tokenBalance ?? 0n) + t.tokenAmount, sealedLamports: (v?.sealedLamports ?? 0n) + t.solLamports });
          await s.updateCoin(coinId, { devTokens: t.tokenAmount });
        }
      }
      await s.updateLaunch(l.id, { steps: setStep(l.steps, "dev_buy", { status: "done", signature: intent?.paymentSignature ?? null, error: null }) });
      await refreshScore(ctx, coinId, s);
    });
    await publishCoin(ctx, coinId);
  });
}

/** Scheduler tick: resume paid standard launches whose company-side pipeline has not finished (restarts / RPC errors). */
export async function resumeLaunches(ctx: Ctx): Promise<number> {
  if (ctx.config.mode !== "live") return 0;
  let n = 0;
  for (const c of await ctx.store.listCoins({ status: ["pending"], launchType: "standard", includeHidden: true })) {
    const l = await ctx.store.getLaunchByCoin(c.id);
    const i = l?.intentId ? await ctx.store.getIntent(l.intentId) : null;
    if (i?.status !== "settled") continue;
    try { await runLaunchPipeline(ctx, c.id); n++; } catch { /* logged / recorded in steps */ }
  }
  return n;
}

/**
 * Create the coin's SPL mint on-chain from the company wallet (live). Idempotent + resumable:
 *  create_mint: createAccountWithSeed (mint) + initializeMint2(6 dec, mint & freeze authority = company) + company ATA
 *  init_curve:  Metaplex CreateMetadataAccountV3 (update authority = company, immutable) + mintTo(TOTAL SUPPLY -> company ATA)
 *  init_vault:  setAuthority(MintTokens -> None) + setAuthority(FreezeAccount -> None)
 * Each step is sent by the single-flight sender and FINALIZED before the next; signatures land in launch steps.
 * Finally re-reads the mint and asserts both authorities are revoked and supply == TOKEN_TOTAL_SUPPLY.
 */
export async function ensureMintLive(ctx: Ctx, coinId: string): Promise<string> {
  const company = companyKey(ctx);
  const coin = await ctx.store.getCoin(coinId);
  const launch = await ctx.store.getLaunchByCoin(coinId);
  if (!coin || !launch) throw new Error("coin/launch not found");
  const seed = mintSeed(ctx.config.sessionSecret, coinId);
  const mint = await mintAddressFor(company, seed);
  const mintStr = mint.toBase58();
  if (coin.mint && coin.mint !== mintStr) return coin.mint;
  if (coin.hiddenMint && coin.hiddenMint !== mintStr) throw new Error("stored mint does not match the derived mint (SESSION_SECRET changed?) — admin action required");
  if (!coin.hiddenMint && !coin.mint) await ctx.store.updateCoin(coinId, { hiddenMint: mintStr });

  const step = async (id: LaunchStepId, fn: () => Promise<string | null>) => {
    const cur = (await ctx.store.getLaunch(launch.id))!;
    if (cur.steps.find((x) => x.id === id)?.status === "done") return;
    await ctx.store.updateLaunch(launch.id, { steps: setStep(cur.steps, id, { status: "running", error: null }) });
    await publishCoin(ctx, coinId);
    try {
      const sig = await fn();
      const l2 = (await ctx.store.getLaunch(launch.id))!;
      await ctx.store.updateLaunch(launch.id, { steps: setStep(l2.steps, id, { status: "done", signature: sig, error: null }) });
    } catch (e) {
      const msg = e instanceof Error ? e.message.slice(0, 300) : "unknown";
      const l2 = (await ctx.store.getLaunch(launch.id))!;
      await ctx.store.updateLaunch(launch.id, { steps: setStep(l2.steps, id, { status: "error", error: msg }) });
      ctx.alert(`launch ${launch.id} step ${id} failed: ${msg}`, { coinId });
      throw e;
    }
    await publishCoin(ctx, coinId);
  };

  await step("create_mint", async () => ((await ctx.rpc.accountExists(mintStr)) ? null : ctx.txSender.sendCompany(`create_mint:${coinId}`, createMintIxs(company, mint, seed))));
  await step("init_curve", async () => ((await ctx.rpc.accountExists(metadataPda(mint).toBase58())) ? null
    : ctx.txSender.sendCompany(`init_curve:${coinId}`, metadataAndSupplyIxs(company, mint, { name: coin.name, symbol: coin.ticker, uri: coin.metadataUri }))));
  await step("init_vault", async () => {
    const a = await ctx.rpc.mintAuthorities(mintStr);
    if (a.mintAuthority === null && a.freezeAuthority === null) return null;
    return ctx.txSender.sendCompany(`init_vault:${coinId}`, revokeIxs(company, mint, { mint: a.mintAuthority !== null, freeze: a.freezeAuthority !== null }));
  });
  const fin = await ctx.rpc.mintAuthorities(mintStr);
  if (fin.mintAuthority !== null || fin.freezeAuthority !== null) throw new Error("mint/freeze authority still set after revoke");
  if (BigInt(fin.supply) !== TOKEN_TOTAL_SUPPLY) throw new Error(`unexpected supply ${fin.supply}`);
  // privacy: move the custodied supply into the company shielded balance (creates the mint's ring interface)
  try { await shieldCustody(ctx, mintStr); } catch (e) {
    ctx.alert(`shielding custody of ${mintStr} failed (retried on resume / topped up per payout): ${e instanceof Error ? e.message.slice(0, 200) : "unknown"}`, { coinId });
  }
  return mintStr;
}
