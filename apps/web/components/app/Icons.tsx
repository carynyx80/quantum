import type { SVGProps } from "react";

type P = SVGProps<SVGSVGElement>;
const base = (props: P) => ({
  viewBox: "0 0 24 24",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.6,
  strokeLinecap: "round" as const,
  strokeLinejoin: "round" as const,
  "aria-hidden": true,
  ...props,
});

export const IconDiscover = (p: P) => (<svg {...base(p)}><circle cx="12" cy="12" r="9" /><path d="m15.5 8.5-2 5-5 2 2-5z" /></svg>);
export const IconLaunch = (p: P) => (<svg {...base(p)}><path d="M12 3c3 2 5 5.5 5 9.5L15 17H9l-2-4.5C7 8.5 9 5 12 3z" /><circle cx="12" cy="10" r="1.6" /><path d="M9 17l-1.5 3.5M15 17l1.5 3.5M12 17v4" /></svg>);
export const IconSuperposition = (p: P) => (<svg {...base(p)}><circle cx="12" cy="12" r="2" /><ellipse cx="12" cy="12" rx="9" ry="3.6" /><ellipse cx="12" cy="12" rx="9" ry="3.6" transform="rotate(60 12 12)" /><ellipse cx="12" cy="12" rx="9" ry="3.6" transform="rotate(120 12 12)" /></svg>);
export const IconEntangled = (p: P) => (<svg {...base(p)}><circle cx="8" cy="12" r="4.5" /><circle cx="16" cy="12" r="4.5" /></svg>);
export const IconPortfolio = (p: P) => (<svg {...base(p)}><rect x="3" y="7" width="18" height="13" rx="2" /><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M3 12h18" /></svg>);
export const IconVault = (p: P) => (<svg {...base(p)}><rect x="3" y="4" width="18" height="16" rx="2" /><circle cx="12" cy="12" r="3.5" /><path d="M12 8.5V7M12 17v-1.5M15.5 12H17M7 12h1.5" /></svg>);
export const IconScore = (p: P) => (<svg {...base(p)}><path d="M4 18a8 8 0 1 1 16 0" /><path d="M12 18l4-6" /><circle cx="12" cy="18" r="1" /></svg>);
export const IconRewards = (p: P) => (<svg {...base(p)}><path d="M12 15a5 5 0 1 0 0-10 5 5 0 0 0 0 10z" /><path d="M8.5 13.5 7 21l5-2.5L17 21l-1.5-7.5" /></svg>);
export const IconToken = (p: P) => (<svg {...base(p)}><circle cx="12" cy="12" r="9" /><path d="M9 9h6M12 9v7" /></svg>);
export const IconDocs = (p: P) => (<svg {...base(p)}><path d="M6 3h9l4 4v14H6z" /><path d="M14 3v5h5M9 12h7M9 16h7" /></svg>);
export const IconAdmin = (p: P) => (<svg {...base(p)}><path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z" /><path d="M9 12l2 2 4-4" /></svg>);
export const IconMenu = (p: P) => (<svg {...base(p)}><path d="M4 7h16M4 12h16M4 17h16" /></svg>);
export const IconX = (p: P) => (<svg {...base(p)}><path d="M6 6l12 12M18 6 6 18" /></svg>);
export const IconChevron = (p: P) => (<svg {...base(p)}><path d="m15 6-6 6 6 6" /></svg>);
export const IconAlert = (p: P) => (<svg {...base({ strokeWidth: 2.2, ...p })}><path d="M12 3 2 20h20z" /><path d="M12 10v4M12 17h.01" /></svg>);
export const IconCheck = (p: P) => (<svg {...base({ strokeWidth: 2.2, ...p })}><path d="m5 12 4.5 4.5L19 7" /></svg>);
export const IconInfo = (p: P) => (<svg {...base(p)}><circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" /></svg>);
export const IconExternal = (p: P) => (<svg {...base(p)}><path d="M14 4h6v6M20 4l-9 9M18 14v6H4V6h6" /></svg>);
export const IconLock = (p: P) => (<svg {...base(p)}><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>);
export const IconWallet = (p: P) => (<svg {...base(p)}><path d="M3 7a2 2 0 0 1 2-2h13v4" /><rect x="3" y="7" width="18" height="13" rx="2" /><circle cx="16.5" cy="13.5" r="1.2" /></svg>);
export const IconSearch = (p: P) => (<svg {...base(p)}><circle cx="11" cy="11" r="6.5" /><path d="m20 20-4-4" /></svg>);
export const IconDownload = (p: P) => (<svg {...base(p)}><path d="M12 4v11M7 10l5 5 5-5M5 20h14" /></svg>);
export const IconUpload = (p: P) => (<svg {...base(p)}><path d="M12 20V9M7 14l5-5 5 5M5 4h14" /></svg>);

export const NAV_ICONS: Record<string, (p: P) => React.JSX.Element> = {
  "/app": IconDiscover,
  "/app/launch": IconLaunch,
  "/app/superposition": IconSuperposition,
  "/app/entangled": IconEntangled,
  "/app/portfolio": IconPortfolio,
  "/app/vaults": IconVault,
  "/app/score": IconScore,
  "/app/rewards": IconRewards,
  "/app/agorand": IconToken,
  "/app/qubit": IconToken,
  "/app/docs": IconDocs,
  "/app/admin": IconAdmin,
};
