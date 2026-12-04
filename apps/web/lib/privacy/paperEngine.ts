"use client";
import type { PrivacyEngine, PrivacyEngineSession } from "./types";

const simSig = (op: string) => `SIM${op.toUpperCase()}${Date.now().toString(36)}${"p".repeat(40)}`;

/**
 * PAPER mode: Privacy Rings are simulated. No wallet prompt, no SDK, no network. Intents settle server-side
 * immediately (simulated), so the payment methods are never needed for trading; they exist so Portfolio actions
 * behave consistently.
 */
export const paperEngine: PrivacyEngine = {
  kind: "paper",
  async open({ owner }): Promise<PrivacyEngineSession> {
    return {
      owner,
      fingerprint: "paper",
      isRegistered: async () => true,
      register: async () => [],
      refresh: async () => [],
      deposit: async () => simSig("deposit"),
      transfer: async () => simSig("transfer"),
      withdraw: async () => simSig("withdraw"),
      destroy: () => {},
    };
  },
};
