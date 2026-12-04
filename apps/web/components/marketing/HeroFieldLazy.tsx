"use client";

import dynamic from "next/dynamic";

// Client-only, code-split: never blocks the server-rendered headline (LCP).
const QuantumField = dynamic(() => import("./QuantumField"), { ssr: false, loading: () => null });

export function HeroFieldLazy() {
  return <QuantumField />;
}
