"use client";
import { WalletReadyState } from "@solana/wallet-adapter-base";
import { useWallet } from "@solana/wallet-adapter-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { IconExternal, IconX } from "./Icons";

const isMobileUA = () => typeof navigator !== "undefined" && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent);

export function phantomBrowseLink(url: string, origin: string) {
  return `https://phantom.app/ul/browse/${encodeURIComponent(url)}?ref=${encodeURIComponent(origin)}`;
}
export function solflareBrowseLink(url: string, origin: string) {
  return `https://solflare.com/ul/v1/browse/${encodeURIComponent(url)}?ref=${encodeURIComponent(origin)}`;
}

export function WalletModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { wallets, select } = useWallet();
  const panel = useRef<HTMLDivElement>(null);
  const [mobile, setMobile] = useState(false);
  const [here, setHere] = useState({ url: "", origin: "" });

  useEffect(() => {
    setMobile(isMobileUA());
    setHere({ url: window.location.href, origin: window.location.origin });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    const first = panel.current?.querySelector<HTMLElement>("button, a[href]");
    first?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
      if (e.key === "Tab" && panel.current) {
        const els = Array.from(panel.current.querySelectorAll<HTMLElement>("button, a[href]"));
        if (els.length === 0) return;
        const f = els[0]!;
        const l = els[els.length - 1]!;
        if (e.shiftKey && document.activeElement === f) {
          e.preventDefault();
          l.focus();
        } else if (!e.shiftKey && document.activeElement === l) {
          e.preventDefault();
          f.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      prev?.focus?.();
    };
  }, [open, onClose]);

  const sorted = useMemo(() => {
    const rank = (s: WalletReadyState) => (s === WalletReadyState.Installed ? 0 : s === WalletReadyState.Loadable ? 1 : 2);
    return [...wallets].filter((w) => w.readyState !== WalletReadyState.Unsupported).sort((a, b) => rank(a.readyState) - rank(b.readyState));
  }, [wallets]);
  const anyInstalled = sorted.some((w) => w.readyState === WalletReadyState.Installed);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-center bg-black/80 p-0 backdrop-blur-sm sm:items-center sm:p-4" onMouseDown={onClose}>
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label="Connect a wallet"
        className="qb-sheet w-full max-w-sm rounded-b-none p-6 sm:rounded-3xl"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-sm font-semibold uppercase tracking-[0.14em]">Connect wallet</h2>
          <button aria-label="Close" onClick={onClose} className="-mr-2 grid h-11 w-11 place-items-center text-ash hover:text-fg">
            <IconX className="h-5 w-5" />
          </button>
        </div>
        <ul className="flex flex-col gap-2">
          {sorted.map((w) => {
            const installed = w.readyState === WalletReadyState.Installed || w.readyState === WalletReadyState.Loadable;
            return (
              <li key={w.adapter.name}>
                {installed ? (
                  <button
                    onClick={() => {
                      select(w.adapter.name);
                      onClose();
                    }}
                    className="flex min-h-[48px] w-full items-center gap-3 rounded-2xl bg-fg/[0.04] px-3 text-left text-sm transition-colors hover:bg-fg/[0.08]"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element -- wallet icons are data URIs */}
                    <img src={w.adapter.icon} alt="" width={24} height={24} className="h-6 w-6 rounded grayscale" />
                    <span className="flex-1">{w.adapter.name}</span>
                    {w.readyState === WalletReadyState.Installed && <span className="text-[10px] uppercase tracking-widest text-ash">Detected</span>}
                  </button>
                ) : (
                  <a
                    href={w.adapter.url}
                    target="_blank"
                    rel="noreferrer"
                    className="flex min-h-[48px] w-full items-center gap-3 surface-quiet !rounded-2xl px-3 text-sm text-ash hover:text-fg"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element -- wallet icons are data URIs */}
                    <img src={w.adapter.icon} alt="" width={24} height={24} className="h-6 w-6 rounded opacity-60 grayscale" />
                    <span className="flex-1">Install {w.adapter.name}</span>
                    <IconExternal className="h-4 w-4" />
                  </a>
                )}
              </li>
            );
          })}
        </ul>
        {mobile && !anyInstalled && here.url && (
          <div className="mt-5 pt-1">
            <div className="qb-hair mb-4" />
            <p className="mb-2 text-xs text-ash">No wallet detected in this browser. Open AGORAND inside your wallet app:</p>
            <div className="grid grid-cols-2 gap-2">
              <a className="btn-ghost" href={phantomBrowseLink(here.url, here.origin)}>Open in Phantom</a>
              <a className="btn-ghost" href={solflareBrowseLink(here.url, here.origin)}>Open in Solflare</a>
            </div>
          </div>
        )}
        <p className="mt-4 text-[11px] leading-relaxed text-ash">
          After connecting you&apos;ll sign a one-time message to prove wallet ownership. It costs nothing and sends no transaction.
        </p>
      </div>
    </div>
  );
}
