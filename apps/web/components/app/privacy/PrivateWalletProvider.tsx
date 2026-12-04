"use client";
import { useWallet } from "@solana/wallet-adapter-react";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { storage } from "@/lib/hooks";
import { getPrivacyEngine } from "@/lib/privacy/engine";
import { privacyErrorMessage } from "@/lib/privacy/errors";
import type { PrivacyEngineSession, PrivacyProgress, PrivateBalance } from "@/lib/privacy/types";
import { createRawSigner, WalletBridgeError } from "@/lib/privacy/walletBridge";
import { useConfig } from "../ConfigProvider";
import { useSession } from "../SessionProvider";
import { DepositConsentDialog, type DepositConsent } from "./DepositConsentDialog";

export type PrivateWalletStatus = "off" | "idle" | "deriving" | "checking" | "registering" | "ready" | "error";

export interface PayParams {
  mint: string | null;
  amount: bigint;
  /** e.g. "SOL" or "$PHOT" — shown in the public-deposit consent */
  assetLabel: string;
  /** shielded recipient from the intent (`intent.payTo`); falls back to config.privacy.companyShieldedAddress */
  recipient?: string | null;
  onProgress?: PrivacyProgress;
}

export interface PrivateWalletCtx {
  status: PrivateWalletStatus;
  ready: boolean;
  simulated: boolean;
  /** live only: why private payments can't run right now (blocks every payment) */
  unavailableReason: string | null;
  error: string | null;
  progress: string | null;
  fingerprint: string | null;
  balances: PrivateBalance[] | null;
  balancesError: string | null;
  refreshing: boolean;
  balanceOf: (mint: string | null) => bigint | null;
  enable: () => Promise<void>;
  refresh: () => Promise<void>;
  lock: () => void;
  /** pay AGORAND privately: deposit shortfall (with consent) -> confidential transfer to the company's shielded address */
  pay: (p: PayParams) => Promise<string>;
  deposit: (p: { mint: string | null; amount: bigint; onProgress?: PrivacyProgress }) => Promise<string>;
  withdraw: (p: { mint: string | null; amount: bigint; onProgress?: PrivacyProgress }) => Promise<string>;
}

export class PrivacyCancelled extends Error {
  constructor() {
    super("Deposit cancelled. Nothing was sent.");
    this.name = "PrivacyCancelled";
  }
}

const noop = async () => {
  throw new Error("Private wallet unavailable");
};
const Ctx = createContext<PrivateWalletCtx>({
  status: "off",
  ready: false,
  simulated: true,
  unavailableReason: null,
  error: null,
  progress: null,
  fingerprint: null,
  balances: null,
  balancesError: null,
  refreshing: false,
  balanceOf: () => null,
  enable: async () => {},
  refresh: async () => {},
  lock: () => {},
  pay: noop,
  deposit: noop,
  withdraw: noop,
});
export const usePrivateWallet = () => useContext(Ctx);

/** paper only: remembers that the simulated private wallet was enabled (nothing secret is ever stored) */
const paperKey = (wallet: string) => `agorand:pw.paper.${wallet}`;
const legacyPaperKey = (wallet: string) => `qubit.pw.paper.${wallet}`;

export function PrivateWalletProvider({ children }: { children: React.ReactNode }) {
  const { config } = useConfig();
  const { session } = useSession();
  const { wallet, publicKey, signMessage } = useWallet();
  const owner = session && publicKey && session.wallet === publicKey.toBase58() ? session.wallet : null;
  const mode = config?.mode ?? null;
  const simulated = mode !== "live";
  const cluster = config?.cluster ?? "devnet";
  const privacy = config?.privacy;
  const unavailableReason =
    !config || simulated
      ? null
      : !privacy
        ? "The API doesn't report a Privacy Rings configuration."
        : privacy.unavailableReason ?? (!privacy.enabled ? "Privacy Rings are disabled on the server." : null);
  const company = privacy?.companyShieldedAddress ?? null;

  const [status, setStatus] = useState<PrivateWalletStatus>("off");
  const [error, setError] = useState<string | null>(null);
  const [progress, setProgress] = useState<string | null>(null);
  const [balances, setBalances] = useState<PrivateBalance[] | null>(null);
  const [balancesError, setBalancesError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [consent, setConsent] = useState<DepositConsent | null>(null);
  const sessionRef = useRef<PrivacyEngineSession | null>(null);
  const consentResolve = useRef<((ok: boolean) => void) | null>(null);
  const busy = useRef(false);

  const signer = useMemo(() => (owner ? createRawSigner(wallet?.adapter, owner, cluster) : null), [wallet, owner, cluster]);

  const lock = useCallback(() => {
    sessionRef.current?.destroy();
    sessionRef.current = null;
    setBalances(null);
    setBalancesError(null);
    setProgress(null);
    setError(null);
  }, []);

  // owner / mode changed -> drop keys from memory
  useEffect(() => {
    lock();
    if (!owner || !mode) {
      setStatus("off");
      return;
    }
    if (mode !== "live" && storage.getMigrated(paperKey(owner), legacyPaperKey(owner), true) === "1") {
      void getPrivacyEngine(mode).then(async (engine) => {
        sessionRef.current = await engine.open({ owner, cluster, signMessage: async () => new Uint8Array(64) });
        setStatus("ready");
      });
      return;
    }
    setStatus("idle");
    return lock;
  }, [owner, mode, cluster, lock]);

  const refresh = useCallback(async () => {
    const s = sessionRef.current;
    if (!s) return;
    setRefreshing(true);
    try {
      setBalances(await s.refresh());
      setBalancesError(null);
    } catch (e) {
      setBalancesError(privacyErrorMessage(e));
    } finally {
      setRefreshing(false);
    }
  }, []);

  const enable = useCallback(async () => {
    if (!owner || !mode || busy.current) return;
    if (unavailableReason) {
      setError(unavailableReason);
      setStatus("error");
      return;
    }
    busy.current = true;
    setError(null);
    try {
      const engine = await getPrivacyEngine(mode);
      if (engine.kind !== "paper" && !signMessage) throw new Error("Your wallet can't sign messages, which is required to derive your private wallet keys.");
      setStatus("deriving");
      setProgress("Sign the key-derivation message in your wallet…");
      const s = await engine.open({ owner, cluster, signMessage: signMessage ?? (async () => new Uint8Array(64)) });
      sessionRef.current = s;
      setStatus("checking");
      setProgress("Checking registration…");
      if (!(await s.isRegistered())) {
        if (!signer) throw new Error("Connect your wallet first");
        setStatus("registering");
        await s.register(signer, setProgress);
      }
      if (engine.kind === "paper") storage.set(paperKey(owner), "1", true);
      setStatus("ready");
      setProgress(null);
      void refresh();
    } catch (e) {
      sessionRef.current?.destroy();
      sessionRef.current = null;
      setProgress(null);
      const msg = e instanceof WalletBridgeError ? e.message : /reject|denied|cancel/i.test(String(e)) ? "Request rejected in wallet." : privacyErrorMessage(e);
      setError(msg);
      setStatus("error");
    } finally {
      busy.current = false;
    }
  }, [owner, mode, cluster, signMessage, signer, unavailableReason, refresh]);

  const askConsent = useCallback(
    (c: DepositConsent) =>
      new Promise<boolean>((resolve) => {
        consentResolve.current = resolve;
        setConsent(c);
      }),
    [],
  );
  const answer = useCallback((ok: boolean) => {
    consentResolve.current?.(ok);
    consentResolve.current = null;
    setConsent(null);
  }, []);

  const active = useCallback(() => {
    const s = sessionRef.current;
    if (!s || status !== "ready") throw new Error("Enable your private wallet first.");
    if (unavailableReason) throw new Error(`Private payments unavailable: ${unavailableReason}`);
    if (!signer) throw new Error("Connect your wallet first");
    return { s, signer };
  }, [status, unavailableReason, signer]);

  const deposit = useCallback(
    async (p: { mint: string | null; amount: bigint; onProgress?: PrivacyProgress }) => {
      const { s, signer: sign } = active();
      const sig = await s.deposit({ mint: p.mint, amount: p.amount }, sign, p.onProgress);
      void refresh();
      return sig;
    },
    [active, refresh],
  );

  const withdraw = useCallback(
    async (p: { mint: string | null; amount: bigint; onProgress?: PrivacyProgress }) => {
      const { s, signer: sign } = active();
      const sig = await s.withdraw({ mint: p.mint, amount: p.amount }, sign, p.onProgress);
      void refresh();
      return sig;
    },
    [active, refresh],
  );

  const pay = useCallback(
    async ({ mint, amount, assetLabel, recipient, onProgress }: PayParams) => {
      const { s, signer: sign } = active();
      const payTo = recipient ?? company;
      if (!payTo) throw new Error("Private payments unavailable: AGORAND's private wallet address isn't configured.");
      onProgress?.("Reading your private balance…");
      const current = await s.refresh();
      setBalances(current);
      const have = current.find((b) => b.mint === mint)?.amount ?? 0n;
      if (have < amount) {
        const shortfall = amount - have;
        const ok = await askConsent({ mint, amount: shortfall, assetLabel, paying: amount });
        if (!ok) throw new PrivacyCancelled();
        await s.deposit({ mint, amount: shortfall }, sign, (m) => onProgress?.(`Deposit (public): ${m}`));
      }
      const sig = await s.transfer({ recipient: payTo, mint, amount }, sign, (m) => onProgress?.(`Private payment: ${m}`));
      void refresh();
      return sig;
    },
    [active, company, askConsent, refresh],
  );

  const balanceOf = useCallback((mint: string | null) => (balances ? (balances.find((b) => b.mint === mint)?.amount ?? 0n) : null), [balances]);

  const value: PrivateWalletCtx = {
    status,
    ready: status === "ready",
    simulated,
    unavailableReason,
    error,
    progress,
    fingerprint: sessionRef.current?.fingerprint ?? null,
    balances,
    balancesError,
    refreshing,
    balanceOf,
    enable,
    refresh,
    lock: () => {
      lock();
      if (owner) {
        storage.remove(paperKey(owner), true);
        storage.remove(legacyPaperKey(owner), true);
      }
      setStatus(owner ? "idle" : "off");
    },
    pay,
    deposit,
    withdraw,
  };

  return (
    <Ctx.Provider value={value}>
      {children}
      <DepositConsentDialog consent={consent} onAnswer={answer} />
    </Ctx.Provider>
  );
}
