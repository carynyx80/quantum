"use client";
import type { Intent, IntentResponse, IntentStatus } from "@qubit/shared";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { useCallback, useRef, useState } from "react";
import { api, ApiError, errorMessage } from "./api";
import { uuid } from "./crypto";
import { signAndSend, TxError, waitForConfirmation } from "./tx";

export const TERMINAL_INTENT: readonly IntentStatus[] = ["settled", "refunded", "failed", "expired"];
export const isTerminal = (s: IntentStatus) => TERMINAL_INTENT.includes(s);

export type FlowStage = "idle" | "creating" | "signing" | "verifying" | "done" | "error";

export interface IntentFlowState {
  stage: FlowStage;
  intent: Intent | null;
  simulated: boolean;
  /** signature of the user's payment tx (live) */
  paymentSig: string | null;
  /** client-side problem (wallet rejection, network, timeout); intent-level errors live on intent.error */
  error: string | null;
}

const IDLE: IntentFlowState = { stage: "idle", intent: null, simulated: false, paymentSig: null, error: null };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const CONFIRM_WINDOW_MS = 120_000;
const POLL_WINDOW_MS = 180_000;
const POLL_EVERY_MS = 1_500;

/** Errors from intentConfirm that mean "try again shortly" (tx not finalized yet / API blip). */
function retriable(e: unknown): boolean {
  if (!(e instanceof ApiError)) return false;
  return e.offline || e.status === 409 || e.status === 425 || e.status === 503 || /not_finalized|not_found_yet|pending/.test(e.code);
}

/**
 * Two-step intent flow (see @qubit/shared intents.ts):
 *   create (POST action, one idempotency key per attempt) -> sign + send unsignedTx -> POST intentConfirm -> poll intent.
 * Paper responses are already settled and skip the wallet. A synchronous lock blocks double submits.
 */
export function useIntentFlow() {
  const wallet = useWallet();
  const { connection } = useConnection();
  const [state, setState] = useState<IntentFlowState>(IDLE);
  const lock = useRef(false);
  const key = useRef<string | null>(null);

  const patch = useCallback((p: Partial<IntentFlowState>) => setState((s) => ({ ...s, ...p })), []);

  const verify = useCallback(
    async (intent: Intent, signature: string): Promise<Intent> => {
      patch({ stage: "verifying", intent, paymentSig: signature, error: null });
      // Client-side sanity wait (HTTP polling, best effort). The service is the authority and checks at `finalized`.
      await waitForConfirmation(connection, signature, 90_000);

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
    [connection, patch],
  );

  const finish = useCallback(
    (intent: Intent, simulated: boolean, paymentSig: string | null) => {
      key.current = null; // terminal: next attempt is a new intent
      setState({ stage: "done", intent, simulated, paymentSig, error: null });
      return intent;
    },
    [],
  );

  /** Returns the terminal intent, or null if the attempt errored / was blocked by the lock. */
  const run = useCallback(
    async (create: (idempotencyKey: string) => Promise<IntentResponse>): Promise<Intent | null> => {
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
          if (!resp.unsignedTx) throw new Error("The API did not return a payment transaction.");
          setState({ ...IDLE, stage: "signing", intent });
          try {
            sig = await signAndSend(resp.unsignedTx, wallet, connection);
          } catch (e) {
            if (e instanceof TxError && e.rejected) key.current = null; // nothing paid: a retry may start fresh
            throw e;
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
    [wallet, connection, verify, finish],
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
