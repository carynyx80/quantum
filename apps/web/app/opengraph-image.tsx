import { ImageResponse } from "next/og";

export const alt = "QUBIT — The first quantum launchpad on Solana";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", background: "#0A0A0A", color: "#EDEDED", padding: 72 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 20 }}>
          <div style={{ width: 56, height: 56, borderRadius: 999, border: "3px solid #BDBDBD", display: "flex", alignItems: "center", justifyContent: "center" }}>
            <div style={{ width: 12, height: 12, borderRadius: 999, background: "#EDEDED" }} />
          </div>
          <div style={{ fontSize: 32, letterSpacing: 8, fontWeight: 600 }}>QUBIT</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ fontSize: 96, fontWeight: 700, lineHeight: 0.95, letterSpacing: -4 }}>THE FIRST QUANTUM LAUNCHPAD.</div>
          <div style={{ fontSize: 30, color: "#8A8A8A", marginTop: 28 }}>Can&apos;t be sniped. Can&apos;t be cloned. Can&apos;t be rugged fast. On Solana.</div>
        </div>
      </div>
    ),
    size,
  );
}
