import type { Metadata, Viewport } from "next";
import { Inter, JetBrains_Mono } from "next/font/google";
import "./globals.css";

const sans = Inter({ subsets: ["latin"], variable: "--font-sans", display: "swap" });
const mono = JetBrains_Mono({ subsets: ["latin"], variable: "--font-mono", display: "swap" });

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000"),
  title: { default: "QUBIT — The first quantum launchpad on Solana", template: "%s · QUBIT" },
  description: "Coins that can't be sniped, can't be cloned, and can't be rugged fast. On Solana.",
  icons: { icon: "/logo.png", apple: "/logo.png" },
  openGraph: { title: "QUBIT", description: "The first quantum launchpad on Solana.", images: ["/logo.png"] },
  twitter: { card: "summary_large_image", images: ["/logo.png"] },
};

export const viewport: Viewport = { themeColor: "#0A0A0A", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${mono.variable}`}>
      <body className="grain min-h-dvh bg-black font-sans text-fg">{children}</body>
    </html>
  );
}
