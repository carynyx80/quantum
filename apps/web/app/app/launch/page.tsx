import type { Metadata } from "next";
import { LaunchForm } from "@/components/app/launch/LaunchForm";
import { PageHeader } from "@/components/app/ui";

export const metadata: Metadata = { title: "Launch" };

export default function LaunchPage() {
  return (
    <div>
      <PageHeader eyebrow="New coin" title="Launch" subtitle="Unsnipeable superposition launch, WOTS-sealed dev vault, clone shield. Fixed 1B supply." />
      <LaunchForm />
    </div>
  );
}
