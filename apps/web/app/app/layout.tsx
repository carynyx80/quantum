import type { Metadata } from "next";
import { AppShell } from "@/components/app/AppShell";
import WalletProviders from "@/components/app/WalletProviders";
import "@/components/app/app.css";

export const metadata: Metadata = {
  title: { default: "App", template: "%s · AGORAND" },
  robots: { index: false },
};

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <WalletProviders>
      <AppShell>{children}</AppShell>
    </WalletProviders>
  );
}
