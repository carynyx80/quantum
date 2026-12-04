export const PALETTE = {
  black: "#0A0A0A",
  nearBlack: "#111111",
  graphite: "#1C1C1C",
  ash: "#8A8A8A",
  lightAsh: "#BDBDBD",
  text: "#EDEDED",
} as const;

export const LAMPORTS_PER_SOL = 1_000_000_000n;
export const TOKEN_DECIMALS = 6;
export const TOKEN_TOTAL_SUPPLY = 1_000_000_000n * 10n ** 6n;        // 1B, fixed
export const CURVE_TOKEN_SUPPLY = 793_100_000n * 10n ** 6n;          // sold on curve
export const DEV_MAX_ALLOCATION = 50_000_000n * 10n ** 6n;           // max to vault (5%)
export const VIRTUAL_SOL_RESERVES = 30n * LAMPORTS_PER_SOL;
export const VIRTUAL_TOKEN_RESERVES = 1_073_000_000n * 10n ** 6n;
export const TRADE_FEE_BPS = 100; // 1% platform fee on curve trades
export const DEFAULT_VAULT_TIMELOCK_SEC = 24 * 60 * 60;
export const DEFAULT_WINDOW_MIN_SEC = 5 * 60;
export const DEFAULT_WINDOW_MAX_SEC = 15 * 60;

export const QUBIT_TIERS = [
  { tier: "electron", minBalance: 100_000n * 10n ** 6n, launchDiscountBps: 1000, earlyAccessSec: 30 },
  { tier: "photon", minBalance: 1_000_000n * 10n ** 6n, launchDiscountBps: 2500, earlyAccessSec: 60 },
  { tier: "quark", minBalance: 10_000_000n * 10n ** 6n, launchDiscountBps: 5000, earlyAccessSec: 120 },
] as const;

export const SIDEBAR_ITEMS = [
  { href: "/app", label: "Discover" },
  { href: "/app/launch", label: "Launch" },
  { href: "/app/superposition", label: "Superposition" },
  { href: "/app/entangled", label: "Entangled Pairs" },
  { href: "/app/portfolio", label: "Portfolio" },
  { href: "/app/vaults", label: "Vaults" },
  { href: "/app/score", label: "Quantum Score" },
  { href: "/app/rewards", label: "Rewards" },
  { href: "/app/agorand", label: "$qAGORAND" },
  { href: "/app/docs", label: "Docs" },
  { href: "/app/admin", label: "Admin", adminOnly: true },
] as const;

export const solscanTx = (sig: string, cluster: string) =>
  `https://solscan.io/tx/${sig}${cluster === "mainnet-beta" ? "" : `?cluster=${cluster}`}`;
export const solscanAccount = (addr: string, cluster: string) =>
  `https://solscan.io/account/${addr}${cluster === "mainnet-beta" ? "" : `?cluster=${cluster}`}`;
