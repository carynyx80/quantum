"use client";

import dynamic from "next/dynamic";

// Client-only, code-split: never blocks the server-rendered headline (LCP).
const HeroField = dynamic(() => import("./HeroField"), { ssr: false, loading: () => null });

export function HeroFieldLazy() {
  return <HeroField />;
}
