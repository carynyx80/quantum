import type { Metadata } from "next";
import { Cinematic } from "@/components/cinematic/Cinematic";

export const metadata: Metadata = { title: "Entering", robots: { index: false } };

export default function EnterPage() {
  return <Cinematic />;
}
