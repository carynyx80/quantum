"use client";
import {
  type CloneCheckResult,
  type Coin,
  type CreateLaunchRequest,
  type CreateLaunchResponse,
  type LaunchStep,
  type LaunchStepId,
  type LaunchType,
  wots,
} from "@qubit/shared";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError, errorMessage, isAbort, type UploadResponse } from "@/lib/api";
import { downloadJson, keyfileName, randomBytes, sha256Hex, uuid, type VaultKeyfile } from "@/lib/crypto";
import { formatMinutes, lamportsToSol, shortAddr, solToLamports } from "@/lib/format";
import { storage, useDebounced } from "@/lib/hooks";
import { privacyErrorMessage } from "@/lib/privacy/errors";
import { WalletBridgeError } from "@/lib/privacy/walletBridge";
import { EST_BASE_FEE_LAMPORTS, estPriorityFeeLamports } from "@/lib/tx";
import { useWsEvents } from "@/lib/ws";
import { CoinImage } from "../CoinCard";
import { useConfig } from "../ConfigProvider";
import { CompanyWalletLink, CustodialNotice } from "../Custodial";
import { IconAlert, IconCheck, IconDownload, IconEntangled, IconUpload } from "../Icons";
import { PrivateWalletRequired } from "../privacy/PrivateWalletRequired";
import { PrivacyCancelled, usePrivateWallet } from "../privacy/PrivateWalletProvider";
import { useSession } from "../SessionProvider";
import { useWalletModal } from "../WalletProviders";
import { AccountLink, Badge, Card, CloneBadge, ErrorState, ScoreBadge, SectionTitle } from "../ui";
import { ImageCropper } from "./ImageCropper";
import { LIVE_STEP_LABEL, LIVE_STEP_ORDER, LaunchStepper, STEP_ORDER } from "./LaunchStepper";

const DRAFT_KEY = "agorand:launch.draft.v1";
/** Pre-rename key: read once so an in-flight launch keeps its idempotency key / paySig (never pay twice). */
const LEGACY_DRAFT_KEY = "qubit.launch.draft.v1";
/** Custodial live mode: the user makes exactly one PRIVATE payment; mint/metadata/rent are paid by the company wallet. */
const CHAIN_TX_COUNT = 1;
/** Mainnet safety buffer on top of launch fee + dev buy (network + priority fees, headroom). */
const FEE_BUFFER_LAMPORTS = 10_000_000n;
const COIN_SETUP_TIMEOUT_MS = 5 * 60_000;

interface Draft { idempotencyKey: string; wotsSeedHex: string; spSeedHex: string; /** live: payment already sent for this launch (never pay twice) */ paySig?: string }

function loadDraft(): Draft {
  const raw = storage.getMigrated(DRAFT_KEY, LEGACY_DRAFT_KEY, true);
  if (raw) {
    try {
      const d = JSON.parse(raw) as Partial<Draft>;
      if (typeof d.idempotencyKey === "string" && typeof d.wotsSeedHex === "string" && d.wotsSeedHex.length === 64 && typeof d.spSeedHex === "string" && d.spSeedHex.length === 64) {
        return d as Draft;
      }
    } catch {
      /* regenerate */
    }
  }
  const d: Draft = { idempotencyKey: uuid(), wotsSeedHex: wots.toHex(randomBytes(32)), spSeedHex: wots.toHex(randomBytes(32)) };
  storage.set(DRAFT_KEY, JSON.stringify(d), true);
  return d;
}

const isHttpsUrl = (s: string) => {
  try {
    const u = new URL(s);
    return u.protocol === "https:";
  } catch {
    return false;
  }
};

const initialSteps = (order: LaunchStepId[] = STEP_ORDER): LaunchStep[] => order.map((id) => ({ id, status: "idle", signature: null, error: null }));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function LaunchForm() {
  const { config, error: configError, reload: reloadConfig } = useConfig();
  const { session } = useSession();
  const { setOpen } = useWalletModal();
  const wallet = useWallet();
  const { connection } = useConnection();
  const pw = usePrivateWallet();
  const privateReady = pw.ready && !pw.unavailableReason;
  const [payNote, setPayNote] = useState<string | null>(null);

  const [draft, setDraft] = useState<Draft | null>(null);
  useEffect(() => setDraft(loadDraft()), []);

  const [name, setName] = useState("");
  const [ticker, setTicker] = useState("");
  const [description, setDescription] = useState("");
  const [x, setX] = useState("");
  const [telegram, setTelegram] = useState("");
  const [website, setWebsite] = useState("");
  const [devBuy, setDevBuy] = useState("0");
  const [launchType, setLaunchType] = useState<LaunchType>("superposition");
  const [winMin, setWinMin] = useState(5);
  const [winMax, setWinMax] = useState(15);
  const [entangleOn, setEntangleOn] = useState(false);
  const [entangleQ, setEntangleQ] = useState("");
  const [entangleCoin, setEntangleCoin] = useState<Coin | null>(null);
  const [entangleBps, setEntangleBps] = useState(100);

  const [rawSrc, setRawSrc] = useState<string | null>(null);
  const [image, setImage] = useState<{ blob: Blob; url: string } | null>(null);
  const [keyDownloaded, setKeyDownloaded] = useState(false);

  const [clone, setClone] = useState<{ loading: boolean; data: CloneCheckResult | null; error: string | null }>({ loading: false, data: null, error: null });
  const [balance, setBalance] = useState<bigint | null>(null);
  const [balanceErr, setBalanceErr] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [setupNote, setSetupNote] = useState<string | null>(null);

  const [steps, setSteps] = useState<LaunchStep[]>(initialSteps);
  const [phase, setPhase] = useState<"form" | "running" | "done" | "failed">("form");
  const [submitErr, setSubmitErr] = useState<string | null>(null);
  const uploaded = useRef<UploadResponse | null>(null);
  const runLock = useRef(false);
  const watchCoin = useRef<{ id: string; coin: Coin | null } | null>(null);
  const [result, setResult] = useState<CreateLaunchResponse | null>(null);

  const live = config?.mode === "live";
  const simulated = !live;

  // window defaults from config
  useEffect(() => {
    if (!config) return;
    const mn = Math.ceil(config.superpositionMinWindowSec / 60);
    const mx = Math.floor(config.superpositionMaxWindowSec / 60);
    setWinMin((v) => Math.min(Math.max(v, mn), mx));
    setWinMax((v) => Math.min(Math.max(v, mn), mx));
  }, [config]);

  // ---- clone check (debounced) ----
  const cloneKey = useDebounced(`${ticker.trim().toUpperCase()}|${name.trim()}`, 450);
  useEffect(() => {
    const [t, n] = cloneKey.split("|");
    if (!t) {
      setClone({ loading: false, data: null, error: null });
      return;
    }
    const ctrl = new AbortController();
    setClone((c) => ({ ...c, loading: true, error: null }));
    api
      .cloneCheck(t, n ?? "", ctrl.signal)
      .then((data) => setClone({ loading: false, data, error: null }))
      .catch((e: unknown) => !isAbort(e) && setClone({ loading: false, data: null, error: errorMessage(e) }));
    return () => ctrl.abort();
  }, [cloneKey]);

  // ---- entangle search ----
  const eq = useDebounced(entangleQ.trim(), 350);
  const [eResults, setEResults] = useState<Coin[]>([]);
  useEffect(() => {
    if (!entangleOn || !eq) {
      setEResults([]);
      return;
    }
    const ctrl = new AbortController();
    api
      .coins({ tab: "trending", q: eq }, ctrl.signal)
      .then((p) => setEResults(p.items.slice(0, 6)))
      .catch(() => setEResults([]));
    return () => ctrl.abort();
  }, [eq, entangleOn]);

  // live: the company wallet sets the coin up asynchronously after payment; follow it over WS (polling as fallback)
  useWsEvents((e) => {
    if (e.type === "coin.updated" && watchCoin.current && e.coin.id === watchCoin.current.id) watchCoin.current.coin = e.coin;
  });

  // ---- balance (live) ----
  const pk = wallet.publicKey;
  useEffect(() => {
    if (!pk || !live) {
      setBalance(null);
      return;
    }
    let alive = true;
    const load = () =>
      connection
        .getBalance(pk, "confirmed")
        .then((b) => {
          if (!alive) return;
          setBalance(BigInt(b));
          setBalanceErr(false);
        })
        .catch(() => alive && setBalanceErr(true));
    void load();
    const t = setInterval(load, 15_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [pk, live, connection]);

  // ---- derived ----
  const devBuyLamports = solToLamports(devBuy || "0");
  const fee = config ? BigInt(config.launchFeeLamports) : null;
  const network = EST_BASE_FEE_LAMPORTS * BigInt(CHAIN_TX_COUNT);
  const priority = estPriorityFeeLamports(CHAIN_TX_COUNT);
  const payment = fee !== null && devBuyLamports !== null ? fee + devBuyLamports : null;
  const total = payment !== null ? payment + network + priority : null;
  // Private payment: only the part the private balance can't cover is deposited from the public wallet.
  const privateSol = live ? pw.balanceOf(null) : null;
  const shortfall = payment !== null ? (privateSol !== null && privateSol >= payment ? 0n : payment - (privateSol ?? 0n)) : null;
  const required = shortfall !== null ? shortfall + FEE_BUFFER_LAMPORTS : null;
  const insufficient = live && balance !== null && required !== null && balance < required;
  const balanceUnknown = live && !!pk && balance === null;
  const companyWallet = config?.privacy?.companyShieldedAddress ?? null;
  const clusterName = config ? (config.cluster === "mainnet-beta" ? "mainnet" : config.cluster) : "";
  const liveBlocked = live && (insufficient || balanceUnknown || !companyWallet || !!pw.unavailableReason);

  const errors = useMemo(() => {
    const e: Record<string, string> = {};
    if (!name.trim() || name.trim().length > 32) e.name = "1–32 characters";
    if (!/^[A-Z0-9]{1,10}$/.test(ticker)) e.ticker = "1–10 letters/numbers";
    if (description.length > 500) e.description = "Max 500 characters";
    if (x && !isHttpsUrl(x)) e.x = "Must be an https:// URL";
    if (telegram && !isHttpsUrl(telegram)) e.telegram = "Must be an https:// URL";
    if (website && !isHttpsUrl(website)) e.website = "Must be an https:// URL";
    if (devBuyLamports === null) e.devBuy = "Invalid SOL amount";
    if (!image) e.image = "Upload a square image";
    if (launchType === "superposition" && config) {
      const mn = config.superpositionMinWindowSec;
      const mx = config.superpositionMaxWindowSec;
      if (winMin * 60 < mn || winMax * 60 > mx) e.window = `Window must be within ${formatMinutes(mn)}–${formatMinutes(mx)}`;
      else if (winMin >= winMax) e.window = "Window start must be before window end";
    }
    if (entangleOn && !entangleCoin) e.entangle = "Pick a coin to entangle with";
    if (entangleOn && (entangleBps < 1 || entangleBps > 1000)) e.entangle = "Share must be 1–1000 bps";
    return e;
  }, [name, ticker, description, x, telegram, website, devBuyLamports, image, launchType, config, winMin, winMax, entangleOn, entangleCoin, entangleBps]);
  const valid = Object.keys(errors).length === 0;
  const paused = config?.paused.global || config?.paused.launches;

  const onFile = (f: File | undefined) => {
    if (!f) return;
    if (!f.type.startsWith("image/")) return setSubmitErr("Please choose an image file.");
    if (f.size > 8 * 1024 * 1024) return setSubmitErr("Image must be under 8 MB.");
    setSubmitErr(null);
    const reader = new FileReader();
    reader.onload = () => typeof reader.result === "string" && setRawSrc(reader.result);
    reader.readAsDataURL(f);
  };
  useEffect(() => () => {
    if (image) URL.revokeObjectURL(image.url);
  }, [image]);

  const keyfile = useCallback(
    (coinId: string | null): VaultKeyfile | null =>
      draft
        ? {
            version: 1,
            kind: "agorand-vault-key",
            seedHex: draft.wotsSeedHex,
            keyIndex: 0,
            coin: { id: coinId, name: name.trim(), ticker },
            superpositionSeedHex: launchType === "superposition" ? draft.spSeedHex : undefined,
            createdAt: new Date().toISOString(),
          }
        : null,
    [draft, name, ticker, launchType],
  );

  const download = (coinId: string | null) => {
    const k = keyfile(coinId);
    if (!k) return;
    downloadJson(keyfileName(k), k);
    setKeyDownloaded(true);
  };

  const patchStep = (id: LaunchStepId, p: Partial<LaunchStep>) => setSteps((xs) => xs.map((s) => (s.id === id ? { ...s, ...p } : s)));
  const mergeSteps = (server: LaunchStep[]) =>
    setSteps((xs) =>
      xs.map((s) => {
        const sv = server.find((v) => v.id === s.id);
        if (!sv) return s;
        if (s.status === "done" && sv.status !== "done") return s; // keep locally confirmed
        return { ...s, ...sv, signature: sv.signature ?? s.signature };
      }),
    );

  const run = async () => {
    if (!draft || !config || runLock.current) return;
    runLock.current = true;
    setConfirming(false);
    setPhase("running");
    setSubmitErr(null);
    setSetupNote(null);
    if (live) setSteps((xs) => (xs[1]?.id === "finalize" ? xs : LIVE_STEP_ORDER.map((id) => xs.find((s) => s.id === id) ?? { id, status: "idle", signature: null, error: null })));
    let current: LaunchStepId = "upload";
    try {
      // 1) upload
      if (!uploaded.current) {
        if (!image) throw new Error("Image missing");
        patchStep("upload", { status: "running", error: null });
        uploaded.current = await api.upload(image.blob, {
          name: name.trim(),
          symbol: ticker,
          description: description.trim(),
          socials: { x: x || undefined, telegram: telegram || undefined, website: website || undefined },
        });
      }
      patchStep("upload", { status: "done", error: null });

      // 2) create launch (idempotent)
      current = "create_mint";
      const seed = wots.fromHex(draft.wotsSeedHex);
      const req: CreateLaunchRequest = {
        idempotencyKey: draft.idempotencyKey,
        name: name.trim(),
        ticker,
        description: description.trim(),
        imageUrl: uploaded.current.imageUrl,
        metadataUri: uploaded.current.metadataUri,
        socials: { ...(x ? { x } : {}), ...(telegram ? { telegram } : {}), ...(website ? { website } : {}) },
        devBuyLamports: (devBuyLamports ?? 0n).toString(),
        launchType,
        wotsPubkeyHash: wots.toHex(wots.pubkeyHash(seed, 0)),
        ...(launchType === "superposition"
          ? {
              windowMinSec: winMin * 60,
              windowMaxSec: winMax * 60,
              seedCommitment: await sha256Hex(wots.fromHex(draft.spSeedHex)),
              // PAPER ONLY: the server simulates the reveal, so it needs the seed (sealed at rest until collapse).
              ...(!live ? { seed: draft.spSeedHex } : {}),
            }
          : {}),
        ...(entangleOn && entangleCoin ? { entangleWithCoinId: entangleCoin.id, entangleBps } : {}),
      };
      let resp = await api.launch(req);
      setResult(resp);
      mergeSteps(resp.steps.filter((s) => s.id !== "upload"));

      // paper: server executes; poll idempotently while steps are still pending
      if (!live) {
        for (let i = 0; i < 20 && resp.steps.some((s) => s.id !== "upload" && (s.status === "running" || s.status === "idle")); i++) {
          await new Promise((r) => setTimeout(r, 1500));
          resp = await api.launch(req);
          setResult(resp);
          mergeSteps(resp.steps.filter((s) => s.id !== "upload"));
        }
      } else {
        // live (custodial): one PRIVATE payment (launch fee + dev buy) to AGORAND's shielded address (unsignedTxs is unused).
        // Then confirm step "finalize"; the company wallet creates the mint + metadata, mints the supply and
        // revokes authorities asynchronously, which we follow via WS coin.updated / GET coin.
        const launchId = resp.launchId;
        const payStep = resp.steps.find((s) => s.id === "finalize");
        if (payStep?.status !== "done") {
          current = "finalize";
          patchStep("finalize", { status: "running", error: null });
          let sig = draft.paySig ?? null; // a retry never pays twice
          if (!sig) {
            // Private payment (confidential transfer) of launch fee + dev buy to AGORAND's shielded address.
            // The server's quoted amount wins (tier discounts); falls back to config fee + dev buy.
            const quoted = readPayAmount(resp);
            const amount = quoted ?? payment;
            if (amount === null) throw new Error("Couldn't determine the launch payment amount.");
            try {
              sig = await pw.pay({ mint: null, amount, assetLabel: "SOL", onProgress: setPayNote });
            } catch (e) {
              throw e instanceof PrivacyCancelled || e instanceof WalletBridgeError ? e : new Error(privacyErrorMessage(e));
            } finally {
              setPayNote(null);
            }
            const nextDraft: Draft = { ...draft, paySig: sig };
            storage.set(DRAFT_KEY, JSON.stringify(nextDraft), true);
            setDraft(nextDraft);
          }
          patchStep("finalize", { status: "running", signature: sig, error: null });
          let upd: Partial<CreateLaunchResponse> | null = null;
          const until = Date.now() + 120_000;
          while (!upd) {
            try {
              upd = await api.launchConfirm(launchId, "finalize", sig);
            } catch (e) {
              // the API only accepts finalized signatures: wait and retry
              const retry = e instanceof ApiError && (e.code === "not_finalized" || e.status === 409 || e.status === 425 || e.offline);
              if (!retry || Date.now() > until) throw e;
              await sleep(2000);
            }
          }
          patchStep("finalize", { status: "done", signature: sig, error: null });
          if (upd.steps) {
            mergeSteps(upd.steps.filter((v) => v.id !== "upload" && v.id !== "finalize"));
            resp = { ...resp, steps: upd.steps };
          }
        }

        // company-wallet setup (async)
        const coinId = resp.coin.id;
        watchCoin.current = { id: coinId, coin: null };
        const order: LaunchStepId[] = ["create_mint", "init_curve", "init_vault", "dev_buy"];
        const markDoneThrough = (n: number) =>
          setSteps((xs) => xs.map((s) => (order.indexOf(s.id) > -1 && order.indexOf(s.id) < n ? { ...s, status: "done", error: null } : order.indexOf(s.id) === n ? { ...s, status: "running" } : s)));
        markDoneThrough(0);
        current = "create_mint";
        const deadline = Date.now() + COIN_SETUP_TIMEOUT_MS;
        let lastPoll = 0;
        for (;;) {
          if (Date.now() - lastPoll > 2500) {
            lastPoll = Date.now();
            try {
              const c = await api.coin(coinId);
              if (watchCoin.current) watchCoin.current.coin = c;
            } catch {
              /* transient; keep watching */
            }
          }
          const c = watchCoin.current?.coin ?? null;
          if (c?.status === "failed") throw new Error("The company wallet could not finish setting up this coin. Your payment will be refunded.");
          if (c && c.status !== "pending") {
            markDoneThrough(order.length);
            setResult((r) => (r ? { ...r, coin: c } : r));
            break;
          }
          if (c?.mint) markDoneThrough(1);
          if (Date.now() > deadline) {
            setSetupNote("Payment verified. The company wallet is still setting up the coin; follow progress on the coin page.");
            break;
          }
          await sleep(500);
        }
        watchCoin.current = null;
        resp = { ...resp, steps: resp.steps.map((s) => ({ ...s, status: s.status === "error" ? "error" : "done" })) };
      }
      const failed = resp.steps.find((s) => s.status === "error");
      if (failed) {
        setPhase("failed");
        return;
      }
      setPhase("done");
      storage.remove(DRAFT_KEY, true);
      storage.remove(LEGACY_DRAFT_KEY, true); // next launch gets a fresh key + idempotency key
    } catch (e) {
      const msg = e instanceof ApiError && e.offline ? "API offline — nothing was double-submitted. Retry when it's back." : errorMessage(e);
      patchStep(current, { status: "error", error: msg });
      setPhase("failed");
      watchCoin.current = null;
    } finally {
      runLock.current = false;
    }
  };

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!session) return setOpen(true);
    if (!valid) return setSubmitErr("Fix the highlighted fields.");
    if (!keyDownloaded) return setSubmitErr("Download your Quantum Vault keyfile first.");
    if (!privateReady) return setSubmitErr("Enable your private wallet first. Every AGORAND payment is private.");
    if (insufficient) return setSubmitErr("Insufficient SOL balance for this launch.");
    if (live) {
      if (balanceUnknown) return setSubmitErr("Couldn't read your SOL balance. Check your connection and try again.");
      if (!companyWallet) return setSubmitErr("Live launches are unavailable: AGORAND's private wallet address is not configured.");
      setSubmitErr(null);
      return setConfirming(true); // explicit mainnet confirmation before the wallet prompt
    }
    void run();
  };

  const preview: Coin | null = useMemo(
    () => ({
      id: "preview",
      mint: null,
      name: name || "Your coin",
      ticker: ticker || "TICKER",
      description,
      imageUrl: image?.url ?? "",
      metadataUri: "",
      socials: {},
      creator: wallet.publicKey?.toBase58() ?? "",
      launchType,
      status: launchType === "superposition" ? "superposition" : "pending",
      createdAt: new Date(0).toISOString(),
      liveAt: null,
      revealWindowStart: null,
      revealWindowEnd: null,
      seedCommitment: null,
      revealedSeed: null,
      priceSol: null,
      marketCapSol: null,
      volume24hSol: null,
      holders: null,
      curveProgressBps: null,
      cloneStatus: clone.data?.isCopy ? "copy" : "unique",
      score: { sealedDevFunds: 0, lockedLiquidity: 0, revokedAuthorities: 0, cloneStatus: 0, holderConcentration: 0, sniperShare: 0, total: 0 },
      entangledWith: entangleCoin?.id ?? null,
      hidden: false,
      flagged: false,
    }),
    [name, ticker, description, image, wallet.publicKey, launchType, clone.data, entangleCoin],
  );

  if (configError) return <ErrorState error={configError} onRetry={reloadConfig} />;

  if (phase !== "form") {
    const coinId = result?.coin.id;
    return (
      <div className="mx-auto max-w-xl space-y-4">
        <Card>
          <SectionTitle right={<Badge variant={simulated ? "muted" : "solid"}>{simulated ? "Paper · simulated" : "Live"}</Badge>}>
            Launching ${ticker}
          </SectionTitle>
          <LaunchStepper steps={steps} simulated={simulated} retrying={phase === "running"} onRetry={() => void run()} labels={live ? LIVE_STEP_LABEL : undefined} />
          {setupNote && <p className="mt-3 text-sm text-ash" data-testid="launch-setup-note">{setupNote}</p>}
          {live && <CustodialNotice topic="launch" className="mt-4" />}
          {phase === "done" && coinId && (
            <div className="mt-5 space-y-3" data-testid="launch-success">
              <p className="flex items-center gap-2 font-semibold"><IconCheck className="h-4 w-4" /> ${ticker} is launched.</p>
              <div className="flex flex-wrap gap-2">
                <Link href={`/app/coin/${coinId}`} className="btn-primary" data-testid="view-coin">View coin</Link>
                <button className="btn-ghost" onClick={() => download(coinId)}>
                  <IconDownload className="h-4 w-4" /> Re-download keyfile (with coin id)
                </button>
              </div>
            </div>
          )}
          {phase === "failed" && (
            <p className="mt-4 flex items-start gap-2 text-sm font-semibold" role="alert">
              <IconAlert className="mt-0.5 h-4 w-4 shrink-0" /> A step failed. Retry is safe: the launch is idempotent and never double-launches.
            </p>
          )}
        </Card>
      </div>
    );
  }

  const field = (k: string) => (errors[k] ? <p className="mt-1 text-xs font-semibold">{errors[k]}</p> : null);

  return (
    <form onSubmit={submit} className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_340px]" data-testid="launch-form" noValidate>
      <div className="space-y-6">
        <Card className="space-y-4">
          <SectionTitle>Identity</SectionTitle>
          <div className="flex gap-4">
            <label className="grid h-24 w-24 shrink-0 cursor-pointer place-items-center overflow-hidden surface-quiet !rounded-2xl hover:border-fg/50" aria-label="Upload image">
              {image ? (
                // eslint-disable-next-line @next/next/no-img-element -- local blob preview
                <img src={image.url} alt="Coin image preview" className="h-full w-full object-cover" />
              ) : (
                <span className="flex flex-col items-center gap-1 text-[10px] uppercase tracking-widest text-ash"><IconUpload className="h-5 w-5" />Image</span>
              )}
              <input type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="sr-only" onChange={(e) => { onFile(e.target.files?.[0]); e.target.value = ""; }} data-testid="image-input" />
            </label>
            <div className="flex-1 space-y-3">
              <div>
                <label className="label" htmlFor="l-name">Name</label>
                <input id="l-name" className="input" maxLength={32} value={name} onChange={(e) => setName(e.target.value)} placeholder="Schrödinger's Cat" />
                {name && field("name")}
              </div>
              <div>
                <label className="label" htmlFor="l-ticker">Ticker</label>
                <input id="l-ticker" className="input font-mono uppercase" maxLength={10} value={ticker} onChange={(e) => setTicker(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))} placeholder="CAT" />
                {ticker && field("ticker")}
              </div>
            </div>
          </div>
          {!image && <p className="text-xs text-ash">Square crop is applied before upload.</p>}
          <CloneWarning state={clone} ticker={ticker} />
          <div>
            <label className="label" htmlFor="l-desc">Description</label>
            <textarea id="l-desc" className="input min-h-[96px] py-3" maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} />
            {field("description")}
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            {([["X", x, setX, "x"], ["Telegram", telegram, setTelegram, "telegram"], ["Website", website, setWebsite, "website"]] as const).map(([label, v, set, k]) => (
              <div key={k}>
                <label className="label" htmlFor={`l-${k}`}>{label}</label>
                <input id={`l-${k}`} className="input" value={v} onChange={(e) => set(e.target.value)} placeholder="https://" />
                {field(k)}
              </div>
            ))}
          </div>
        </Card>

        <Card className="space-y-4">
          <SectionTitle>Launch type</SectionTitle>
          <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Launch type">
            {(["superposition", "standard"] as const).map((t) => (
              <button
                type="button"
                role="radio"
                aria-checked={launchType === t}
                key={t}
                onClick={() => setLaunchType(t)}
                className={`rounded-2xl p-4 text-left transition-colors ${launchType === t ? "bg-fg/[0.05] ring-2 ring-inset ring-fg" : "bg-fg/[0.02] text-ash hover:bg-fg/[0.04]"}`}
              >
                <p className="font-semibold capitalize text-fg">{t}</p>
                <p className="mt-1 text-xs">
                  {t === "superposition" ? "Mint hidden. Everyone commits, then one clearing price at a random moment inside the window. Unsnipeable." : "Goes live on the bonding curve immediately."}
                </p>
              </button>
            ))}
          </div>
          {launchType === "superposition" && (
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="label" htmlFor="l-wmin">Window opens (min)</label>
                <input id="l-wmin" type="number" className="input font-mono" value={winMin} min={1} onChange={(e) => setWinMin(Number(e.target.value))} />
              </div>
              <div>
                <label className="label" htmlFor="l-wmax">Window closes (min)</label>
                <input id="l-wmax" type="number" className="input font-mono" value={winMax} min={1} onChange={(e) => setWinMax(Number(e.target.value))} />
              </div>
              <p className="col-span-2 text-xs text-ash">
                Collapse between T+{winMin}m and T+{winMax}m. The exact moment is derived from a secret seed committed now (sha256) and revealed after collapse.
                {config && ` Allowed: ${formatMinutes(config.superpositionMinWindowSec)}–${formatMinutes(config.superpositionMaxWindowSec)}.`}
              </p>
              <div className="col-span-2">{field("window")}</div>
            </div>
          )}
          <div>
            <label className="label" htmlFor="l-dev">Dev buy (SOL)</label>
            <input id="l-dev" className="input font-mono" inputMode="decimal" value={devBuy} onChange={(e) => setDevBuy(e.target.value)} />
            {field("devBuy")}
            <p className="mt-1 text-xs text-ash">Dev tokens are held by the company wallet in your WOTS-sealed vault, with a {config ? formatMinutes(config.vaultTimelockSec) : "24h"} public timelock enforced by the AGORAND service.</p>
          </div>
          <div className="rounded-2xl bg-fg/[0.03] p-3">
            <label className="flex min-h-[44px] items-center gap-3 text-sm">
              <input type="checkbox" checked={entangleOn} onChange={(e) => setEntangleOn(e.target.checked)} className="h-5 w-5 accent-fg" />
              <IconEntangled className="h-4 w-4" /> Entangle with another coin (optional)
            </label>
            {entangleOn && (
              <div className="mt-2 space-y-2">
                {entangleCoin ? (
                  <div className="flex items-center gap-2 text-sm">
                    <CoinImage coin={entangleCoin} size={28} />
                    <span className="flex-1">{entangleCoin.name} <span className="font-mono text-ash">${entangleCoin.ticker}</span></span>
                    <button type="button" className="btn-ghost min-h-[36px] px-3 text-xs" onClick={() => setEntangleCoin(null)}>Change</button>
                  </div>
                ) : (
                  <>
                    <input className="input" placeholder="Search coin to entangle" value={entangleQ} onChange={(e) => setEntangleQ(e.target.value)} aria-label="Search coin to entangle" />
                    {eResults.length > 0 && (
                      <ul className="space-y-1">
                        {eResults.map((c) => (
                          <li key={c.id}>
                            <button type="button" onClick={() => setEntangleCoin(c)} className="flex min-h-[44px] w-full items-center gap-2 rounded-lg px-2 text-left text-sm hover:bg-fg/[0.05]">
                              <CoinImage coin={c} size={24} /> {c.name} <span className="font-mono text-ash">${c.ticker}</span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                  </>
                )}
                <label className="block">
                  <span className="label">Share of each buy routed to partner (bps)</span>
                  <input type="number" className="input font-mono" min={1} max={1000} value={entangleBps} onChange={(e) => setEntangleBps(Number(e.target.value))} />
                </label>
                {field("entangle")}
              </div>
            )}
          </div>
        </Card>

        <Card className="space-y-3" data-testid="vault-key-card">
          <SectionTitle right={keyDownloaded ? <Badge variant="solid"><IconCheck className="h-3 w-3" />Saved</Badge> : <Badge variant="heavy">Required</Badge>}>
            Quantum vault key
          </SectionTitle>
          <p className="text-sm text-ash-light">
            A Winternitz one-time signature key was generated in your browser. It controls your dev vault — the only way to request a withdrawal. It is <strong className="text-fg">never sent to the server</strong>. Lose it and the vault is sealed forever.
          </p>
          <button type="button" className={keyDownloaded ? "btn-ghost" : "btn-primary"} onClick={() => download(null)} disabled={!draft} data-testid="download-keyfile">
            <IconDownload className="h-4 w-4" /> {keyDownloaded ? "Download again" : "Download keyfile"}
          </button>
        </Card>
      </div>

      <div className="space-y-6 lg:sticky lg:top-20 lg:self-start">
        <div>
          <p className="label">Preview</p>
          <PreviewCard coin={preview} />
        </div>
        <Card data-testid="cost-breakdown">
          <SectionTitle right={simulated && <Badge variant="muted">Paper</Badge>}>Cost</SectionTitle>
          <dl className="space-y-1.5 font-mono text-xs">
            <Row k="Launch fee" v={fee !== null ? `${lamportsToSol(fee, 6)} SOL` : "—"} />
            <Row k="Dev buy" v={devBuyLamports !== null ? `${lamportsToSol(devBuyLamports, 6)} SOL` : "—"} />
            <Row k={`Network fee (est., ${CHAIN_TX_COUNT} tx)`} v={`${lamportsToSol(network, 6)} SOL`} />
            <Row k="Priority fee (est.)" v={`${lamportsToSol(priority, 6)} SOL`} />
            <Row k="Mint, metadata, rent" v="paid by AGORAND" />
            <div className="qb-hair my-3" />
            <Row k="Total (est.)" v={total !== null ? `${lamportsToSol(total, 6)} SOL` : "—"} strong />
            {live && <Row k="Private balance" v={privateSol !== null ? `${lamportsToSol(privateSol, 6)} SOL` : "enable private wallet"} />}
            {live && <Row k="Public balance needed (+0.01 SOL buffer)" v={required !== null ? `${lamportsToSol(required, 6)} SOL` : "—"} />}
            {live && <Row k="Your public balance" v={balance !== null ? `${lamportsToSol(balance, 6)} SOL` : balanceErr ? "unavailable" : "—"} />}
          </dl>
          {simulated && <p className="mt-2 text-[11px] text-ash">Paper mode: transactions are simulated, no SOL is spent.</p>}
          {live && (
            <p className="mt-2 text-[11px] text-ash">
              You make one private payment (launch fee + dev buy) to AGORAND&apos;s private wallet. If your private balance is short, the difference is deposited from your public
              wallet first — that deposit is public on-chain; the payment after it is private. Custody: company wallet <CompanyWalletLink />.
            </p>
          )}
          {insufficient && (
            <p className="mt-2 flex items-center gap-2 rounded-xl ring-2 ring-inset ring-fg/70 p-2 text-xs font-semibold" role="alert" data-testid="insufficient-balance">
              <IconAlert className="h-4 w-4" /> Insufficient balance.
            </p>
          )}
          <CustodialNotice topic="launch" className="mt-3" />
        </Card>
        {paused && <p className="flex items-center gap-2 rounded-2xl ring-2 ring-inset ring-fg/70 p-3 text-sm font-semibold"><IconAlert className="h-4 w-4" />Launches are paused by the platform.</p>}
        {submitErr && <p className="flex items-start gap-2 text-sm font-semibold" role="alert" data-testid="launch-error"><IconAlert className="mt-0.5 h-4 w-4 shrink-0" />{submitErr}</p>}
        {session && confirming && live && payment !== null && companyWallet ? (
          <Card className="space-y-3 !ring-2 !ring-fg" data-testid="launch-confirm-step">
            <p className="text-sm font-semibold" role="alert">
              You are paying {lamportsToSol(payment, 9)} SOL privately on {clusterName} to {shortAddr(companyWallet)}
            </p>
            <p className="text-xs text-ash">
              Recipient: AGORAND&apos;s private wallet <AccountLink addr={companyWallet} /> (Helius Privacy Rings; the amount is encrypted on-chain). Plus ~{lamportsToSol(network + priority, 6)} SOL network fees. This is a real, irreversible transfer.
            </p>
            {payNote && <p className="text-xs text-ash" aria-live="polite">{payNote}</p>}
            <div className="flex gap-2">
              <button type="button" className="btn-primary flex-1" onClick={() => void run()} disabled={liveBlocked || !!paused} data-testid="launch-confirm">Confirm &amp; sign</button>
              <button type="button" className="btn-ghost" onClick={() => setConfirming(false)}>Cancel</button>
            </div>
          </Card>
        ) : session ? (
          <>
          <PrivateWalletRequired action="launch" />
          <button className="btn-primary w-full" disabled={!draft || !config || !!paused || liveBlocked || !privateReady} data-testid="launch-submit">
            {launchType === "superposition" ? "Launch into superposition" : "Launch"}
          </button>
          </>
        ) : (
          <button type="button" className="btn-primary w-full" onClick={() => setOpen(true)}>Connect wallet to launch</button>
        )}
        {!keyDownloaded && <p className="text-center text-xs text-ash">Download your vault keyfile to enable launch.</p>}
      </div>

      {rawSrc && (
        <ImageCropper
          src={rawSrc}
          onCancel={() => setRawSrc(null)}
          onDone={(blob) => {
            setImage({ blob, url: URL.createObjectURL(blob) });
            uploaded.current = null;
            setRawSrc(null);
          }}
        />
      )}
    </form>
  );
}

/** Server-quoted launch payment (lamports), if the API includes one. */
function readPayAmount(resp: CreateLaunchResponse): bigint | null {
  const r = resp as CreateLaunchResponse & { payAmount?: unknown; intent?: { payAmount?: unknown } };
  const v = typeof r.payAmount === "string" ? r.payAmount : typeof r.intent?.payAmount === "string" ? r.intent.payAmount : null;
  if (v === null || !/^\d+$/.test(v)) return null;
  return BigInt(v);
}

function Row({ k, v, strong }: { k: string; v: string; strong?: boolean }) {
  return (
    <div className={`flex justify-between gap-2 ${strong ? "text-sm font-semibold" : ""}`}>
      <dt className={strong ? "" : "text-ash"}>{k}</dt>
      <dd>{v}</dd>
    </div>
  );
}

function PreviewCard({ coin }: { coin: Coin }) {
  return (
    <div className={`surface flex flex-col gap-3 p-5 ${coin.status === "superposition" ? "qb-superpose qb-shimmer" : ""}`} data-testid="launch-preview">
      <div className="flex items-start gap-3">
        {coin.imageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element -- local blob preview
          <img src={coin.imageUrl} alt="" className="h-16 w-16 rounded-xl object-cover" />
        ) : (
          <div className="grid h-16 w-16 place-items-center rounded-xl bg-fg/[0.07] font-mono text-xs text-ash">{coin.ticker.slice(0, 3)}</div>
        )}
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-2">
            <p className="truncate font-display text-lg font-semibold">{coin.name}</p>
            <ScoreBadge score={coin.score.total} />
          </div>
          <p className="font-mono text-xs text-ash">${coin.ticker}</p>
          <div className="mt-2 flex flex-wrap gap-1">
            {coin.status === "superposition" && <Badge className="qb-superpose qb-shimmer !border-transparent"><span className="qb-flicker">Superposition</span></Badge>}
            <CloneBadge status={coin.cloneStatus} />
            {coin.entangledWith && <Badge>Entangled</Badge>}
          </div>
        </div>
      </div>
      {coin.description && <p className="line-clamp-3 text-xs text-ash">{coin.description}</p>}
      <p className="text-[10px] uppercase tracking-widest text-ash">Score is computed after launch</p>
    </div>
  );
}

function CloneWarning({ state, ticker }: { state: { loading: boolean; data: CloneCheckResult | null; error: string | null }; ticker: string }) {
  if (!ticker) return null;
  if (state.loading && !state.data) return <p className="text-xs text-ash">Checking ${ticker} against existing coins…</p>;
  if (state.error) return <p className="flex items-center gap-2 text-xs font-semibold"><IconAlert className="h-3.5 w-3.5" /> Clone check unavailable: {state.error}</p>;
  if (!state.data) return null;
  const d = state.data;
  return (
    <div className="space-y-2" data-testid="clone-check">
      {d.isCopy ? (
        <div className="rounded-2xl border-[3px] border-fg p-4" role="alert" data-testid="copy-warning">
          <p className="flex items-center gap-3 text-3xl font-black tracking-tight"><IconAlert className="h-8 w-8" /> COPY</p>
          <p className="mt-2 text-sm">
            ${d.ticker} already exists ({d.matches.length} match{d.matches.length === 1 ? "" : "es"}). Your coin will be permanently labeled <strong>COPY</strong> and score 0 on clone status.
          </p>
          <ul className="mt-2 space-y-0.5 text-xs text-ash">
            {d.matches.slice(0, 4).map((m) => (
              <li key={`${m.source}:${m.coinId}`}>{m.name} (${m.ticker}) · {m.source} · {new Date(m.createdAt).toLocaleDateString()}</li>
            ))}
          </ul>
        </div>
      ) : (
        <p className="flex items-center gap-2 text-xs"><IconCheck className="h-3.5 w-3.5" /> ${d.ticker} looks original.</p>
      )}
      {!d.dexscreenerAvailable && (
        <p className="flex items-center gap-2 text-xs text-ash"><IconAlert className="h-3.5 w-3.5" /> External source (DexScreener) is unavailable — only AGORAND coins were checked.</p>
      )}
    </div>
  );
}
