import { ImageResponse } from "next/og";

export const alt = "AGORAND — The first privacy quantum launchpad. Powered by Helius Privacy Rings. On Solana.";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

/** Black + ash only. The mark mirrors public/logo.png: an "A" orbited by a privacy ring carrying one qubit. */
function Mark({ s = 72 }: { s?: number }) {
  return (
    <svg width={s} height={s} viewBox="0 0 512 512">
      <rect width="512" height="512" rx="96" fill="#0A0A0A" />
      <g transform="translate(256 288) rotate(-18.3)">
        <path d="M -196 0 A 196 62 0 0 1 196 0" fill="none" stroke="#8A8A8A" strokeWidth="14" strokeLinecap="round" />
      </g>
      <path d="M132 420 L256 96 L380 420" fill="none" stroke="#EDEDED" strokeWidth="46" strokeLinecap="round" strokeLinejoin="round" />
      <g transform="translate(256 288) rotate(-18.3)">
        <path d="M 196 0 A 196 62 0 0 1 -196 0" fill="none" stroke="#0A0A0A" strokeWidth="30" />
        <path d="M 196 0 A 196 62 0 0 1 -196 0" fill="none" stroke="#BDBDBD" strokeWidth="14" strokeLinecap="round" />
      </g>
      <circle cx="426" cy="264" r="28" fill="#0A0A0A" />
      <circle cx="426" cy="264" r="15" fill="#EDEDED" />
    </svg>
  );
}

export default function OpengraphImage() {
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", background: "#0A0A0A", color: "#EDEDED", padding: 72 }}>
        <div style={{ display: "flex", alignItems: "center", gap: 20 }}>
          <Mark />
          <div style={{ fontSize: 32, letterSpacing: 10, fontWeight: 600 }}>AGORAND</div>
          <div style={{ display: "flex", marginLeft: 16, fontSize: 18, color: "#8A8A8A", border: "1px solid #1C1C1C", borderRadius: 999, padding: "6px 14px", letterSpacing: 3 }}>$qAGORAND</div>
        </div>
        <div style={{ display: "flex", flexDirection: "column" }}>
          <div style={{ fontSize: 88, fontWeight: 700, lineHeight: 0.95, letterSpacing: -4, maxWidth: 1000 }}>THE FIRST PRIVACY QUANTUM LAUNCHPAD</div>
          <div style={{ fontSize: 40, color: "#BDBDBD", marginTop: 24, fontWeight: 700, letterSpacing: -1 }}>POWERED BY HELIUS PRIVACY RINGS.</div>
        </div>
      </div>
    ),
    size,
  );
}
