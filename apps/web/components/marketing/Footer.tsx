import Image from "next/image";
import Link from "next/link";
import { BetaBadge } from "./BetaBadge";

// Placeholder handle; replace with the official AGORAND account before launch.
const X_URL = "https://x.com/agorand";

export function Footer() {
  return (
    <footer className="relative px-5 py-12 sm:px-8">
      <div className="mx-auto flex max-w-6xl flex-col gap-8 md:flex-row md:items-center md:justify-between">
        <div className="flex items-center gap-3">
          <Image src="/logo.png" alt="" width={24} height={24} className="rounded" />
          <span className="font-display text-sm font-semibold tracking-[0.24em]">AGORAND</span>
          <BetaBadge />
        </div>
        <nav aria-label="Footer" className="flex flex-wrap items-center gap-2 text-sm text-ash">
          <a href={X_URL} target="_blank" rel="noopener noreferrer" className="inline-flex min-h-[44px] items-center rounded-full px-3 hover:text-fg">
            X / Twitter
          </a>
          <a href="#faq" className="inline-flex min-h-[44px] items-center rounded-full px-3 hover:text-fg">FAQ</a>
          <Link href="/enter" className="inline-flex min-h-[44px] items-center rounded-full px-3 hover:text-fg">Enter App</Link>
        </nav>
      </div>
      <p className="mx-auto mt-8 max-w-6xl text-xs leading-relaxed text-ash">
        AGORAND is experimental, custodial software on Solana: it runs off-chain and funds are held by the AGORAND company wallet. Payments use Helius Privacy Rings (alpha). Nothing here is financial advice. Unaudited unless stated otherwise.
      </p>
    </footer>
  );
}
