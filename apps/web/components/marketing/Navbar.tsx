import Image from "next/image";
import Link from "next/link";
import { BetaBadge } from "./BetaBadge";

const LINKS = [
  { href: "#superposition", label: "Superposition" },
  { href: "#vaults", label: "Vaults" },
  { href: "#clone-shield", label: "Clone Shield" },
  { href: "#score", label: "Score" },
  { href: "#token", label: "$QUBIT" },
  { href: "#faq", label: "FAQ" },
];

export function Navbar() {
  return (
    <header className="sticky top-0 z-50 border-b border-fg/[0.06] bg-black/70 backdrop-blur-xl">
      <nav aria-label="Primary" className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-4 px-5 sm:px-8">
        <Link href="/" className="flex min-h-[44px] items-center gap-2.5" aria-label="QUBIT home">
          <Image src="/logo.png" alt="" width={28} height={28} priority className="rounded-md" />
          <span className="text-sm font-semibold tracking-[0.2em]">QUBIT</span>
        </Link>
        <ul className="hidden items-center gap-1 lg:flex">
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
          <Link href="/enter" className="btn-primary px-6">
            Enter App
          </Link>
        </div>
      </nav>
    </header>
  );
}
