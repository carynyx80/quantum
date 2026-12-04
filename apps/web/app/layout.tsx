import type { Metadata, Viewport } from "next";
import { Instrument_Sans, Martian_Mono, Michroma } from "next/font/google";
import { QuantumBackdrop } from "@/components/quantum/QuantumBackdrop";
import "./globals.css";

// Display: Michroma — wide, machined, calm. Reads "instrument panel / precision physics",
// single weight (400) so it never looks clumsy at hero sizes and costs one file.
const display = Michroma({ subsets: ["latin"], weight: "400", variable: "--font-display", display: "swap" });
// Body: Instrument Sans (variable wght 400–700) — crisp, slightly condensed grotesk with real character at 13–16px.
const sans = Instrument_Sans({ subsets: ["latin"], variable: "--font-sans", display: "swap" });
// Mono: Martian Mono (variable wght + wdth) — characterful, engineered; narrowed to 87.5% in globals.css.
const mono = Martian_Mono({ subsets: ["latin"], axes: ["wdth"], variable: "--font-mono", display: "swap" });

const TITLE = "AGORAND — The first privacy quantum launchpad";
const DESCRIPTION = "The first privacy quantum launchpad, powered by Helius Privacy Rings. On Solana.";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000"),
  title: { default: TITLE, template: "%s · AGORAND" },
  description: DESCRIPTION,
  applicationName: "AGORAND",
  icons: { icon: "/logo.png", apple: "/logo.png" },
  openGraph: { title: TITLE, description: DESCRIPTION, siteName: "AGORAND", type: "website", images: ["/logo.png"] },
  twitter: { card: "summary_large_image", site: "@agorand_xyz", creator: "@agorand_xyz", title: TITLE, description: DESCRIPTION, images: ["/logo.png"] },
};

export const viewport: Viewport = { themeColor: "#0A0A0A", colorScheme: "dark", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${sans.variable} ${mono.variable}`}>
      <body className="grain min-h-dvh font-sans text-fg">
        <QuantumBackdrop />
        {children}
      </body>
    </html>
  );
}
