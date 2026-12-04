import Image from "next/image";
import Link from "next/link";
import { BetaBadge } from "./BetaBadge";
import { XIcon } from "@/components/icons/XIcon";
import { X_HANDLE, X_URL } from "@/lib/env";

const LINKS = [
  { href: "#privacy", label: "Privacy" },
  { href: "#superposition", label: "Superposition" },
  { href: "#vaults", label: "Vaults" },
  { href: "#entangled", label: "Entangled" },
  { href: "#score", label: "Score" },
  { href: "#token", label: "$AGORAND" },
  { href: "#faq", label: "FAQ" },
];

export function Navbar() {
  return (
    <header className="fixed inset-x-0 top-0 z-50 bg-gradient-to-b from-black/80 to-black/30 backdrop-blur-md">
      <nav aria-label="Primary" className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-5 sm:px-8">
        <Link href="/" className="flex min-h-[44px] items-center gap-2.5" aria-label="AGORAND home">
          <Image src="/logo.png" alt="" width={28} height={28} priority className="rounded-md" />
          <span className="font-display text-sm font-semibold tracking-[0.24em]">AGORAND</span>
        </Link>
        <ul className="hidden items-center gap-0.5 lg:flex">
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
