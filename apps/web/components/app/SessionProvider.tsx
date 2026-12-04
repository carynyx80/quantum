"use client";
import type { SessionUser } from "@qubit/shared";
import { useWallet } from "@solana/wallet-adapter-react";
import bs58 from "bs58";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import { api, ApiError, errorMessage } from "@/lib/api";
import { useToast } from "./Toast";

export type SessionStatus = "loading" | "anon" | "signing" | "authed";
interface SessionCtx {
  session: SessionUser | null;
  status: SessionStatus;
  signIn: () => Promise<void>;
  signOut: () => Promise<void>;
}
const Ctx = createContext<SessionCtx>({ session: null, status: "loading", signIn: async () => {}, signOut: async () => {} });
export const useSession = () => useContext(Ctx);

/** Sign-In With Solana: nonce -> wallet.signMessage -> verify (httpOnly cookie). Session read via /me. */
export function SessionProvider({ children }: { children: React.ReactNode }) {
  const wallet = useWallet();
  const { publicKey, signMessage, disconnect } = wallet;
  const toast = useToast();
  const [session, setSession] = useState<SessionUser | null>(null);
  const [status, setStatus] = useState<SessionStatus>("loading");
  const [meLoaded, setMeLoaded] = useState(false);
  const prevKey = useRef<string | null>(null);
  const attempted = useRef(new Set<string>());
  const signing = useRef(false);

  useEffect(() => {
    let alive = true;
    api
      .me()
      .then((u) => {
        if (!alive) return;
        setSession(u);
        setStatus(u ? "authed" : "anon");
      })
      .catch(() => {
        if (alive) setStatus("anon");
      })
      .finally(() => alive && setMeLoaded(true));
    return () => {
      alive = false;
    };
  }, []);

  const doSignIn = useCallback(
    async (wallet58: string) => {
      if (signing.current) return;
      if (!signMessage) {
        toast({ kind: "error", title: "Wallet can't sign messages", body: "Use a wallet that supports message signing to sign in." });
        return;
      }
      signing.current = true;
      setStatus("signing");
      try {
        const { message } = await api.authNonce(wallet58);
        const sig = await signMessage(new TextEncoder().encode(message));
        const user = await api.authVerify(wallet58, bs58.encode(sig), message);
        setSession(user);
        setStatus("authed");
      } catch (e) {
        setStatus("anon");
        const msg = errorMessage(e);
        if (e instanceof ApiError) toast({ kind: "error", title: e.offline ? "API offline" : "Sign-in failed", body: msg });
        else if (/reject|denied|cancel/i.test(msg)) toast({ kind: "info", title: "Sign-in cancelled", body: "You rejected the signature request." });
        else toast({ kind: "error", title: "Sign-in failed", body: msg });
      } finally {
        signing.current = false;
      }
    },
    [signMessage, toast],
  );

  useEffect(() => {
    if (!meLoaded) return;
    const key = publicKey?.toBase58() ?? null;
    const prev = prevKey.current;
    prevKey.current = key;
    if (!key) {
      attempted.current.clear();
      if (prev) {
        // explicit disconnect -> end server session
        setSession(null);
        setStatus("anon");
        api.logout().catch(() => {});
      }
      return;
    }
    if (prev && prev !== key) {
      // wallet/account switched -> drop old session and re-authenticate
      setSession(null);
      setStatus("anon");
      attempted.current.clear();
      void api
        .logout()
        .catch(() => {})
        .then(() => {
          attempted.current.add(key);
          return doSignIn(key);
        });
      return;
    }
    if (session?.wallet === key) return;
    if (attempted.current.has(key)) return;
    attempted.current.add(key);
    if (session && session.wallet !== key) {
      setSession(null);
      void api.logout().catch(() => {}).then(() => doSignIn(key));
      return;
    }
    void doSignIn(key);
  }, [publicKey, meLoaded, session, doSignIn]);

  const signIn = useCallback(async () => {
    const key = publicKey?.toBase58();
    if (key) await doSignIn(key);
  }, [publicKey, doSignIn]);

  const signOut = useCallback(async () => {
    setSession(null);
    setStatus("anon");
    try {
      await api.logout();
    } catch {
      /* ignore: cookie may already be gone */
    }
    try {
      await disconnect();
    } catch {
      /* ignore */
    }
  }, [disconnect]);

  return <Ctx.Provider value={{ session, status, signIn, signOut }}>{children}</Ctx.Provider>;
}
