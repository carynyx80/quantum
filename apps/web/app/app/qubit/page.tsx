"use client";
import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Legacy route: the platform token page moved to /app/agorand ($QUBIT was renamed $qAGORAND). */
export default function LegacyTokenRedirect() {
  const router = useRouter();
  useEffect(() => {
    router.replace("/app/agorand");
  }, [router]);
  return <p className="text-sm text-ash">Redirecting to $qAGORAND…</p>;
}
