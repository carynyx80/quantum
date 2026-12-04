"use client";
import { SIDEBAR_ITEMS } from "@qubit/shared";
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { AUDITED } from "@/lib/env";
import { storage } from "@/lib/hooks";
import { useConfig } from "./ConfigProvider";
import { IconChevron, IconMenu, IconX, NAV_ICONS } from "./Icons";
import { useSession } from "./SessionProvider";
import { WalletButton } from "./WalletButton";

const COLLAPSE_KEY = "qubit.sidebar.collapsed";

function isActive(pathname: string, href: string) {
  if (href === "/app") return pathname === "/app" || pathname.startsWith("/app/coin");
  return pathname === href || pathname.startsWith(`${href}/`);
}

function ModePill() {
  const { config, error, loading } = useConfig();
  if (loading) return <span className="h-7 w-[124px] animate-pulse rounded-full bg-graphite" aria-hidden />;
  if (error || !config)
    return (
      <span className="inline-flex h-7 items-center rounded-full border-2 border-fg/60 px-3 text-[10px] font-bold uppercase tracking-[0.14em]" data-testid="mode-pill-offline">
        API offline
      </span>
    );
  const live = config.mode === "live";
  return (
    <span
      data-testid="mode-pill"
      className={`inline-flex h-7 items-center gap-2 rounded-full px-3 text-[10px] font-semibold uppercase tracking-[0.14em] ${live ? "bg-fg text-black" : "border border-dashed border-fg/40 text-fg"}`}
      title={live ? "Live: real payments to the QUBIT company wallet (custodial, off-chain)" : "Paper mode: transactions are simulated"}
    >
      {live ? "Live" : "Paper"}
      <span className={live ? "text-black/60" : "text-ash"}>·</span>
      {config.cluster === "mainnet-beta" ? "mainnet" : config.cluster}
    </span>
  );
}

function BetaBadge() {
  const { config } = useConfig();
  if (AUDITED || config?.audited) return null;
  return (
    <span className="inline-flex h-7 items-center rounded-full border border-fg/20 px-3 text-[10px] font-semibold uppercase tracking-[0.14em] text-ash-light" data-testid="beta-badge">
      Beta, unaudited
    </span>
  );
}

function Nav({ collapsed, onNavigate }: { collapsed: boolean; onNavigate?: () => void }) {
  const pathname = usePathname() ?? "/app";
  const { session } = useSession();
  const items = SIDEBAR_ITEMS.filter((i) => !("adminOnly" in i && i.adminOnly) || session?.isAdmin);
  return (
    <nav aria-label="App" className="flex flex-col gap-0.5">
      {items.map((item) => {
        const Icon = NAV_ICONS[item.href];
        const active = isActive(pathname, item.href);
        return (
          <Link
            key={item.href}
            href={item.href}
            onClick={onNavigate}
            aria-current={active ? "page" : undefined}
            title={collapsed ? item.label : undefined}
            className={`group flex min-h-[44px] items-center gap-3 rounded-xl px-3 text-sm transition-colors ${
              active ? "bg-fg text-black" : "text-ash-light hover:bg-graphite hover:text-fg"
            } ${collapsed ? "justify-center px-0" : ""}`}
          >
            {Icon && <Icon className="h-5 w-5 shrink-0" />}
            <span className={collapsed ? "sr-only" : "truncate"}>{item.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}

function Logo({ collapsed }: { collapsed: boolean }) {
  return (
    <Link href="/app" className="flex h-11 items-center gap-2.5 px-1" aria-label="QUBIT home">
      <Image src="/logo.png" alt="" width={32} height={32} className="h-8 w-8 rounded-md" priority />
      {!collapsed && <span className="text-sm font-semibold tracking-[0.3em]">QUBIT</span>}
    </Link>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const [collapsed, setCollapsed] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const drawerRef = useRef<HTMLDivElement>(null);
  const burgerRef = useRef<HTMLButtonElement>(null);
  const pathname = usePathname();

  useEffect(() => {
    setCollapsed(storage.get(COLLAPSE_KEY) === "1");
  }, []);
  const toggleCollapsed = () =>
    setCollapsed((c) => {
      storage.set(COLLAPSE_KEY, c ? "0" : "1");
      return !c;
    });

  useEffect(() => setDrawer(false), [pathname]);

  useEffect(() => {
    if (!drawer) return;
    const panel = drawerRef.current;
    panel?.querySelector<HTMLElement>("a, button")?.focus();
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDrawer(false);
      if (e.key === "Tab" && panel) {
        const els = Array.from(panel.querySelectorAll<HTMLElement>("a[href], button"));
        if (!els.length) return;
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
    const burger = burgerRef.current;
    return () => {
      document.body.style.overflow = prevOverflow;
      document.removeEventListener("keydown", onKey);
      burger?.focus();
    };
  }, [drawer]);

  return (
    <div className="flex min-h-dvh">
      {/* Desktop sidebar */}
      <aside
        data-testid="sidebar"
        className={`sticky top-0 hidden h-dvh shrink-0 flex-col border-r border-fg/[0.08] bg-black/80 p-3 transition-[width] duration-200 lg:flex ${collapsed ? "w-[76px]" : "w-[240px]"}`}
      >
        <div className={`mb-4 flex items-center ${collapsed ? "justify-center" : "justify-between"}`}>
          <Logo collapsed={collapsed} />
        </div>
        <div className="qb-scroll-y -mx-1 flex-1 overflow-y-auto px-1">
          <Nav collapsed={collapsed} />
        </div>
        <button
          onClick={toggleCollapsed}
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
          aria-expanded={!collapsed}
          data-testid="sidebar-collapse"
          className="mt-3 flex min-h-[44px] items-center justify-center gap-2 rounded-xl border border-fg/10 text-xs text-ash hover:text-fg"
        >
          <IconChevron className={`h-4 w-4 transition-transform ${collapsed ? "rotate-180" : ""}`} />
          {!collapsed && "Collapse"}
        </button>
      </aside>

      {/* Mobile drawer */}
      {drawer && (
        <div className="fixed inset-0 z-[65] lg:hidden" data-testid="mobile-drawer">
          <div className="absolute inset-0 bg-black/80 backdrop-blur-sm" onClick={() => setDrawer(false)} aria-hidden />
          <div ref={drawerRef} role="dialog" aria-modal="true" aria-label="Menu" className="absolute inset-y-0 left-0 flex w-[min(84vw,300px)] flex-col border-r border-fg/10 bg-black p-3">
            <div className="mb-4 flex items-center justify-between">
              <Logo collapsed={false} />
              <button aria-label="Close menu" onClick={() => setDrawer(false)} className="grid h-11 w-11 place-items-center rounded-xl text-ash hover:text-fg" data-testid="drawer-close">
                <IconX className="h-5 w-5" />
              </button>
            </div>
            <div className="qb-scroll-y flex-1 overflow-y-auto">
              <Nav collapsed={false} onNavigate={() => setDrawer(false)} />
            </div>
          </div>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-40 flex h-16 items-center gap-2 border-b border-fg/[0.08] bg-black/80 px-3 backdrop-blur-xl sm:px-5">
          <button
            ref={burgerRef}
            aria-label="Open menu"
            aria-expanded={drawer}
            onClick={() => setDrawer(true)}
            className="grid h-11 w-11 place-items-center rounded-xl text-fg lg:hidden"
            data-testid="hamburger"
          >
            <IconMenu className="h-5 w-5" />
          </button>
          <div className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden">
            <ModePill />
            <span className="hidden sm:inline-flex">
              <BetaBadge />
            </span>
          </div>
          <WalletButton />
        </header>
        <div className="border-b border-fg/[0.08] px-3 py-1.5 sm:hidden">
          <BetaBadge />
        </div>
        <main className="qb-enter mx-auto w-full max-w-[1280px] flex-1 px-3 py-6 sm:px-6 lg:py-8">{children}</main>
      </div>
    </div>
  );
}
