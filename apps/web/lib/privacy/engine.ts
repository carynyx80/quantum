"use client";
import type { Mode } from "@qubit/shared";
import { paperEngine } from "./paperEngine";
import type { PrivacyDoubleConfig, PrivacyEngine } from "./types";

/**
 * Picks the privacy engine. Paper -> simulated. Live -> the real SDK.
 * E2E builds only (NEXT_PUBLIC_E2E=1 is inlined at build time, so production bundles contain neither this branch
 * nor the test engine): a test can inject `window.__QUBIT_PRIVACY_DOUBLE__` to replace the SDK boundary.
 */
export async function getPrivacyEngine(mode: Mode): Promise<PrivacyEngine> {
  if (mode !== "live") return paperEngine;
  if (process.env.NEXT_PUBLIC_E2E === "1") {
    const d = (window as unknown as { __QUBIT_PRIVACY_DOUBLE__?: PrivacyDoubleConfig }).__QUBIT_PRIVACY_DOUBLE__;
    if (d) return (await import("./testEngine")).createTestEngine(d);
  }
  return (await import("./sdkEngine")).sdkEngine;
}
