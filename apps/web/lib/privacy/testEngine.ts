"use client";
import type { PrivacyDoubleConfig, PrivacyEngine, PrivacyEngineSession, RawTxSigner } from "./types";

/**
 * E2E TEST DOUBLE. Only reachable when the bundle is built with NEXT_PUBLIC_E2E=1 AND the test injected
 * `window.__QUBIT_PRIVACY_DOUBLE__` (see engine.ts). It still drives the real wallet bridge (signMessage + raw
 * signTransaction) so the wallet integration is exercised; only the SDK/network side is faked.
 */
export function createTestEngine(d: PrivacyDoubleConfig): PrivacyEngine {
  const key = (mint: string | null) => mint ?? "sol";
  const bal = (mint: string | null) => BigInt(d.balances[key(mint)] ?? "0");
  const set = (mint: string | null, v: bigint) => {
    d.balances[key(mint)] = v.toString();
  };
  // minimal v1-shaped wire tx: message first (0x81 prefix, 1 required signature, ...), then one empty signature slot
  const fakeTx = () => new Uint8Array([0x81, 1, 0, 0, 7, 7, 7, ...new Uint8Array(64)]);
  const signOnce = async (sign: RawTxSigner) => {
    await sign([fakeTx()]);
  };
  return {
    kind: "test",
    async open({ owner, signMessage }): Promise<PrivacyEngineSession> {
      await signMessage(new TextEncoder().encode("TSPP/derive/v1 (test double)"));
      return {
        owner,
        fingerprint: "testdouble",
        isRegistered: async () => d.registered,
        register: async (sign) => {
          await signOnce(sign);
          d.registered = true;
          d.calls.push({ op: "register", mint: null, amount: "0" });
          return [d.signature];
        },
        refresh: async () =>
          Object.entries(d.balances).map(([k, v]) => ({ mint: k === "sol" ? null : k, amount: BigInt(v) })),
        deposit: async (p, sign) => {
          await signOnce(sign);
          set(p.mint, bal(p.mint) + p.amount);
          d.calls.push({ op: "deposit", mint: p.mint, amount: p.amount.toString() });
          return d.signature;
        },
        transfer: async (p, sign) => {
          if (bal(p.mint) < p.amount) throw new Error("WALLET_INSUFFICIENT_BALANCE");
          await signOnce(sign);
          set(p.mint, bal(p.mint) - p.amount);
          d.calls.push({ op: "transfer", mint: p.mint, amount: p.amount.toString(), recipient: p.recipient });
          return d.signature;
        },
        withdraw: async (p, sign) => {
          if (bal(p.mint) < p.amount) throw new Error("WALLET_INSUFFICIENT_BALANCE");
          await signOnce(sign);
          set(p.mint, bal(p.mint) - p.amount);
          d.calls.push({ op: "withdraw", mint: p.mint, amount: p.amount.toString() });
          return d.signature;
        },
        destroy: () => {},
      };
    },
  };
}
