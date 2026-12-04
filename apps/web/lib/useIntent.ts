"use client";
import type { Intent, IntentResponse, IntentStatus } from "@qubit/shared";
import { useCallback, useRef, useState } from "react";
import { PrivacyCancelled, usePrivateWallet } from "@/components/app/privacy/PrivateWalletProvider";
import { api, ApiError, errorMessage } from "./api";
import { uuid } from "./crypto";
import { privacyErrorMessage } from "./privacy/errors";
import { WalletBridgeError } from "./privacy/walletBridge";

export const TERMINAL_INTENT: readonly IntentStatus[] = ["settled", "refunded", "failed", "expired"];
export const isTerminal = (s: IntentStatus) => TERMINAL_INTENT.includes(s);

export type FlowStage = "idle" | "creating" | "signing" | "verifying" | "done" | "error";

export interface IntentFlowState {
  stage: FlowStage;
  intent: Intent | null;
  simulated: boolean;
  /** signature of the user's private payment tx (live) */
  paymentSig: string | null;
  /** live: what the private payment is doing right now (deposit / proving / wallet approval) */
  progress: string | null;
  /** client-side problem (wallet rejection, network, timeout); intent-level errors live on intent.error */
  error: string | null;
}

const IDLE: IntentFlowState = { stage: "idle", intent: null, simulated: false, paymentSig: null, progress: null, error: null };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const CONFIRM_WINDOW_MS = 120_000;
const POLL_WINDOW_MS = 180_000;
const POLL_EVERY_MS = 1_500;

/** Errors from intentConfirm that mean "try again shortly" (tx not finalized yet / API blip). */
function retriable(e: unknown): boolean {
  if (!(e instanceof ApiError)) return false;
  return e.offline || e.status === 409 || e.status === 425 || e.status === 503 || /not_finalized|not_found_yet|pending/.test(e.code);
}

export interface IntentPayOptions {
  /** mint of the token paid for `payAsset: "token"` intents (sells) */
  tokenMint?: string | null;
  /** label for the token, e.g. "$PHOT" */
  tokenLabel?: string;
}

/**
 * Two-step intent flow (see @qubit/shared intents.ts + privacy.ts):
 *   create (POST action, one idempotency key per attempt) -> PRIVATE payment (confidential transfer of exactly
 *   payAmount to the company's shielded address, after a consented public deposit if the private balance is short)
 *   -> POST intentConfirm {signature} -> poll intent.
 * Paper responses are already settled (simulated) and skip the wallet. A synchronous lock blocks double submits.
 */
export function useIntentFlow() {
  const pw = usePrivateWallet();
  const [state, setState] = useState<IntentFlowState>(IDLE);
  const lock = useRef(false);
  const key = useRef<string | null>(null);

  const patch = useCallback((p: Partial<IntentFlowState>) => setState((s) => ({ ...s, ...p })), []);

  const verify = useCallback(
    async (intent: Intent, signature: string): Promise<Intent> => {
      // The privacy engine already waited for `confirmed`; the service decrypts + verifies the transfer itself.
      patch({ stage: "verifying", intent, paymentSig: signature, progress: null, error: null });
      let current = intent;
      const confirmUntil = Date.now() + CONFIRM_WINDOW_MS;
      for (;;) {
        try {
          current = await api.intentConfirm(intent.id, signature);
          break;
        } catch (e) {
          if (!retriable(e) || Date.now() > confirmUntil) throw e;
          await sleep(2_000);
        }
      }
      patch({ intent: current });

      const pollUntil = Date.now() + POLL_WINDOW_MS;
      while (!isTerminal(current.status)) {
        if (Date.now() > pollUntil) throw new Error("Still verifying on-chain. Your payment is recorded; check again in a minute.");
        await sleep(POLL_EVERY_MS);
        try {
          current = await api.intent(intent.id);
          patch({ intent: current });
        } catch (e) {
          if (!retriable(e)) throw e;
        }
      }
      return current;
    },
    [patch],
  );

  const finish = useCallback(
    (intent: Intent, simulated: boolean, paymentSig: string | null) => {
      key.current = null; // terminal: next attempt is a new intent
      setState({ stage: "done", intent, simulated, paymentSig, progress: null, error: null });
      return intent;
    },
    [],
  );

  /** Returns the terminal intent, or null if the attempt errored / was blocked by the lock. */
  const run = useCallback(
    async (create: (idempotencyKey: string) => Promise<IntentResponse>, opts: IntentPayOptions = {}): Promise<Intent | null> => {
      if (lock.current) return null;
      lock.current = true;
      key.current ??= uuid();
      setState({ ...IDLE, stage: "creating" });
      try {
        const resp = await create(key.current);
        const { intent } = resp;
        if (resp.simulated || isTerminal(intent.status)) return finish(intent, resp.simulated, intent.paymentSignature);
        let sig = intent.paymentSignature; // idempotent replay of an already-paid intent
        if (!sig) {
          // Every live payment is private. A server-built public tx (unsignedTx) is never signed.
          if (!pw.ready) throw new Error("Enable your private wallet first.");
          const token = intent.payAsset === "token";
          const tokenMint = intent.mint ?? opts.tokenMint ?? null; // server-pinned mint wins
          if (token && !tokenMint) throw new Error("This coin has no mint yet; it can't be paid privately.");
          setState({ ...IDLE, stage: "signing", intent, progress: "Preparing private payment…" });
          try {
            sig = await pw.pay({
              mint: token ? tokenMint : null,
              amount: BigInt(intent.payAmount),
              recipient: intent.payTo, // company shielded address pinned on the intent (else config)
              assetLabel: token ? (opts.tokenLabel ?? "tokens") : "SOL",
              onProgress: (progress) => patch({ progress }),
            });
          } catch (e) {
            const rejected = e instanceof PrivacyCancelled || (e instanceof WalletBridgeError && e.rejected);
            if (rejected) key.current = null; // nothing paid: a retry may start fresh
            throw e instanceof PrivacyCancelled || e instanceof WalletBridgeError ? e : new Error(privacyErrorMessage(e));
          }
        }
        const final = await verify(intent, sig);
        return finish(final, false, sig);
      } catch (e) {
        setState((s) => ({ ...s, stage: "error", error: errorMessage(e) }));
        return null;
      } finally {
        lock.current = false;
      }
    },
    [pw, patch, verify, finish],
  );

  /** Re-run verification for a payment that was already sent (after a timeout / network error). */
  const resume = useCallback(async (): Promise<Intent | null> => {
    const { intent, paymentSig } = state;
    if (!intent || !paymentSig || lock.current) return null;
    lock.current = true;
    try {
      const final = await verify(intent, paymentSig);
      return finish(final, false, paymentSig);
    } catch (e) {
      setState((s) => ({ ...s, stage: "error", error: errorMessage(e) }));
      return null;
    } finally {
      lock.current = false;
    }
  }, [state, verify, finish]);

  /** Inputs changed: the next submit is a different intent. */
  const newAttempt = useCallback(() => {
    if (!lock.current) key.current = null;
  }, []);

  const reset = useCallback(() => {
    if (lock.current) return;
    key.current = null;
    setState(IDLE);
  }, []);

  const busy = state.stage === "creating" || state.stage === "signing" || state.stage === "verifying";
  const canResume = state.stage === "error" && !!state.paymentSig && !!state.intent && !isTerminal(state.intent.status);
  return { state, busy, run, resume, canResume, newAttempt, reset };
}
