import type { Metadata } from "next";

export const metadata: Metadata = { title: "$AGORAND" };

export default function AgorandTokenLayout({ children }: { children: React.ReactNode }) {
  return children;
}
