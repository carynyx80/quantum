"use client";
import { useWallet } from "@solana/wallet-adapter-react";
import { useEffect, useRef, useState } from "react";
import { useMounted } from "@/lib/hooks";
import { shortAddr } from "@/lib/format";
import { IconWallet } from "./Icons";
import { useSession } from "./SessionProvider";
import { useToast } from "./Toast";
import { useWalletModal } from "./WalletProviders";

const SIZE = "h-11 w-[168px]";

export function WalletButton() {
  const mounted = useMounted();
  const { publicKey, connected, connecting, wallet } = useWallet();
  const { setOpen } = useWalletModal();
  const { session, status, signIn, signOut } = useSession();
  const toast = useToast();
  const [menu, setMenu] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setMenu(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setMenu(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", esc);
    };
  }, [menu]);

  // Fixed-size placeholder until mounted -> no hydration mismatch / layout shift.
  if (!mounted) return <div className={`${SIZE} rounded-full border border-fg/10 bg-fg/[0.04]`} aria-hidden data-testid="wallet-placeholder" />;

  if (!connected || !publicKey) {
    return (
      <button className={`btn-primary ${SIZE} px-3`} onClick={() => setOpen(true)} disabled={connecting} data-testid="connect-wallet">
        <IconWallet className="h-4 w-4" />
        {connecting ? "Connecting…" : "Connect wallet"}
      </button>
    );
  }

  const addr = publicKey.toBase58();
  const authed = session?.wallet === addr;
  return (
    <div className="relative" ref={ref}>
      <button
        className={`btn-ghost ${SIZE} justify-between px-3`}
        onClick={() => setMenu((m) => !m)}
        aria-haspopup="menu"
        aria-expanded={menu}
        data-testid="wallet-menu"
      >
        <span className="flex items-center gap-2">
          {wallet && (
            // eslint-disable-next-line @next/next/no-img-element -- wallet icons are data URIs
            <img src={wallet.adapter.icon} alt="" width={18} height={18} className="h-[18px] w-[18px] rounded grayscale" />
          )}
          <span className="font-mono text-xs" data-testid="wallet-address">{shortAddr(addr)}</span>
        </span>
        <span
          className={`h-2 w-2 rounded-full ${authed ? "bg-fg" : "border border-ash"}`}
          title={authed ? "Signed in" : "Not signed in"}
          data-testid={authed ? "session-authed" : "session-anon"}
        />
      </button>
      {menu && (
        <div role="menu" className="qb-sheet absolute right-0 top-[calc(100%+6px)] z-50 w-56 p-1.5 text-sm">
          <p className="px-3 py-2 text-[11px] uppercase tracking-widest text-ash">
            {authed ? "Signed in" : status === "signing" ? "Waiting for signature…" : "Not signed in"}
          </p>
          {!authed && (
            <button role="menuitem" className="flex min-h-[44px] w-full items-center rounded-lg px-3 hover:bg-fg/[0.05]" disabled={status === "signing"} onClick={() => { setMenu(false); void signIn(); }}>
              Sign in with Solana
            </button>
          )}
          <button
            role="menuitem"
            className="flex min-h-[44px] w-full items-center rounded-lg px-3 hover:bg-fg/[0.05]"
            onClick={() => {
              navigator.clipboard?.writeText(addr).then(
                () => toast({ kind: "success", title: "Address copied" }),
                () => toast({ kind: "error", title: "Couldn't copy address" }),
              );
              setMenu(false);
            }}
          >
            Copy address
          </button>
          <button role="menuitem" className="flex min-h-[44px] w-full items-center rounded-lg px-3 hover:bg-fg/[0.05]" onClick={() => { setMenu(false); setOpen(true); }}>
            Change wallet
          </button>
          <button role="menuitem" data-testid="disconnect" className="flex min-h-[44px] w-full items-center rounded-lg px-3 hover:bg-fg/[0.05]" onClick={() => { setMenu(false); void signOut(); }}>
            Disconnect
          </button>
        </div>
      )}
    </div>
  );
}
