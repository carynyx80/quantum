import Image from "next/image";
import Link from "next/link";
import { BetaBadge } from "./BetaBadge";
import { XIcon } from "@/components/icons/XIcon";
import { PUMP_URL, TOKEN_MINT, X_HANDLE, X_URL } from "@/lib/env";
import { CopyCA } from "./ContractAddress";

const LINKS = [
  { href: "#privacy", label: "Privacy" },
  { href: "#superposition", label: "Superposition" },
  { href: "#vaults", label: "Vaults" },
  { href: "#entangled", label: "Entangled" },
  { href: "#score", label: "Score" },
  { href: "#token", label: "$qAGORAND" },
  { href: "#faq", label: "FAQ" },
];

export function Navbar() {
  return (
    <header className="fixed inset-x-0 top-0 z-50 bg-gradient-to-b from-black/80 to-black/30 backdrop-blur-md">
      <div className="border-b border-fg/[0.08] bg-black/60">
        <div className="mx-auto flex h-10 max-w-6xl items-center justify-center gap-3 px-5 font-mono text-[11px] sm:px-8 sm:text-xs" data-testid="ca-bar">
          <span className="label shrink-0 text-ash">CA:</span>
          <a href={PUMP_URL} target="_blank" rel="noopener noreferrer" className="min-w-0 truncate text-ash-light underline-offset-4 hover:text-fg hover:underline" title={`$qAGORAND on pump.fun: ${TOKEN_MINT}`}>
            <span className="sm:hidden">{TOKEN_MINT.slice(0, 8)}…{TOKEN_MINT.slice(-8)}</span>
            <span className="hidden sm:inline">{TOKEN_MINT}</span>
          </a>
          <CopyCA />
        </div>
      </div>
      <nav aria-label="Primary" className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-5 sm:px-8">
        <Link href="/" className="flex min-h-[44px] items-center gap-2.5" aria-label="AGORAND home">
          <Image src="/logo.png" alt="" width={28} height={28} priority className="rounded-md" />
          <span className="font-display text-sm font-semibold tracking-[0.24em]">AGORAND</span>
        </Link>
        <ul className="hidden items-center gap-0.5 xl:flex">
          {LINKS.map((l) => (
            <li key={l.href}>
              <a href={l.href} className="inline-flex min-h-[44px] items-center rounded-full px-3 text-sm text-ash transition-colors hover:text-fg">
                {l.label}
              </a>
            </li>
          ))}
        </ul>
        <div className="flex items-center gap-3">
          <BetaBadge className="hidden sm:inline-flex" />
          <a
            href={X_URL}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Agorand on X (${X_HANDLE})`}
            title={X_HANDLE}
            className="inline-flex h-11 w-11 items-center justify-center rounded-full text-ash transition-colors hover:bg-fg/[0.06] hover:text-fg"
          >
            <XIcon className="h-[18px] w-[18px]" />
          </a>
          <Link href="/enter" className="btn-primary px-6">
            Enter App
          </Link>
        </div>
      </nav>
    </header>
  );
}
