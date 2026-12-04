/**
 * Tiny, dependency-free control surface for the global <QuantumBackdrop/>.
 *
 *   import { setQuantumIntensity } from "@/components/quantum/api";
 *   setQuantumIntensity(0.9);           // boost (0..1), eased over ~1.2s
 *   setQuantumIntensity(1, 300);        // boost fast (ease ms)
 *   setQuantumIntensity(null);          // back to the ambient default
 *
 * Or without importing anything (fully decoupled):
 *   window.dispatchEvent(new CustomEvent("agorand:quantum", { detail: { intensity: 0.9, ease: 600 } }));
 *
 * Remember to reset on unmount (`useEffect(() => { setQuantumIntensity(0.8); return () => setQuantumIntensity(null); }, [])`).
 */
export const QUANTUM_EVENT = "agorand:quantum";
/** Ambient level used on every page unless a page asks for more/less. */
export const QUANTUM_DEFAULT_INTENSITY = 0.35;

export type QuantumDetail = { intensity: number | null; ease?: number };

declare global {
  interface Window {
    /** Last requested intensity; read by the backdrop when it lazily initialises after the request was made. */
    __agorandQuantum?: QuantumDetail;
  }
  interface WindowEventMap {
    "agorand:quantum": CustomEvent<QuantumDetail>;
  }
}

export function setQuantumIntensity(intensity: number | null, ease?: number): void {
  if (typeof window === "undefined") return;
  const detail: QuantumDetail = { intensity: intensity == null ? null : Math.min(1, Math.max(0, intensity)), ease };
  window.__agorandQuantum = detail;
  window.dispatchEvent(new CustomEvent<QuantumDetail>(QUANTUM_EVENT, { detail }));
}
