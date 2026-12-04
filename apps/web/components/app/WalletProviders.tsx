"use client";
import { type Adapter, type WalletError, WalletNotReadyError, WalletReadyState } from "@solana/wallet-adapter-base";
import { ConnectionProvider, WalletProvider } from "@solana/wallet-adapter-react";
import { LedgerWalletAdapter } from "@solana/wallet-adapter-ledger";
import { PhantomWalletAdapter } from "@solana/wallet-adapter-phantom";
import { SolflareWalletAdapter } from "@solana/wallet-adapter-solflare";
import { clusterApiUrl } from "@solana/web3.js";
import { createContext, useCallback, useContext, useMemo, useState } from "react";
import { CLUSTER, RPC_URL } from "@/lib/env";
import { ConfigProvider } from "./ConfigProvider";
import { PrivateWalletProvider } from "./privacy/PrivateWalletProvider";
import { SessionProvider } from "./SessionProvider";
import { ToastProvider, useToast } from "./Toast";
import { WalletModal } from "./WalletModal";

interface ModalCtx { open: boolean; setOpen: (v: boolean) => void }
const ModalContext = createContext<ModalCtx>({ open: false, setOpen: () => {} });
export const useWalletModal = () => useContext(ModalContext);

function isRejection(e: WalletError): boolean {
  const s = `${e.name} ${e.message} ${e.error instanceof Error ? e.error.message : ""}`;
  return /reject|denied|cancel|declined/i.test(s);
}

function Inner({ children }: { children: React.ReactNode }) {
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const endpoint = useMemo(() => RPC_URL ?? clusterApiUrl(CLUSTER), []);
  // Backpack and other modern wallets are discovered automatically via Wallet Standard.
  const wallets = useMemo<Adapter[]>(() => [new PhantomWalletAdapter(), new SolflareWalletAdapter(), new LedgerWalletAdapter()], []);

  // Map wallet errors to toasts; never console.error.
  const onError = useCallback(
    (error: WalletError, adapter?: Adapter) => {
      if (error instanceof WalletNotReadyError || (adapter && adapter.readyState === WalletReadyState.NotDetected)) {
        toast({
          kind: "error",
          title: `${adapter?.name ?? "Wallet"} not installed`,
          body: "Install the extension or open this page inside the wallet's in-app browser.",
          action: adapter?.url ? { label: `Get ${adapter.name}`, href: adapter.url } : undefined,
        });
        return;
      }
      if (isRejection(error)) {
        toast({ kind: "info", title: "Request rejected", body: "You declined the request in your wallet." });
        return;
      }
      toast({ kind: "error", title: error.name.replace(/^Wallet/, "Wallet ").replace(/Error$/, " error"), body: error.message || undefined });
    },
    [toast],
  );

  return (
    <ConnectionProvider endpoint={endpoint} config={{ commitment: "confirmed" }}>
      <WalletProvider wallets={wallets} autoConnect onError={onError}>
        <ModalContext.Provider value={{ open, setOpen }}>
          <SessionProvider>
            <PrivateWalletProvider>
              {children}
              <WalletModal open={open} onClose={() => setOpen(false)} />
            </PrivateWalletProvider>
          </SessionProvider>
        </ModalContext.Provider>
      </WalletProvider>
    </ConnectionProvider>
  );
}

export default function WalletProviders({ children }: { children: React.ReactNode }) {
  return (
    <ToastProvider>
      <ConfigProvider>
        <Inner>{children}</Inner>
      </ConfigProvider>
    </ToastProvider>
  );
}
