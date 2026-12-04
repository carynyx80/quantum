import { wots } from "@qubit/shared";

export function randomBytes(n: number): Uint8Array {
  const b = new Uint8Array(n);
  crypto.getRandomValues(b);
  return b;
}

export function uuid(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const b = randomBytes(16);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = wots.toHex(b);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  const buf = new ArrayBuffer(data.byteLength);
  new Uint8Array(buf).set(data);
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return wots.toHex(new Uint8Array(digest));
}

export function downloadJson(filename: string, value: unknown): void {
  const blob = new Blob([JSON.stringify(value, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function readFileText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(typeof r.result === "string" ? r.result : "");
    r.onerror = () => reject(new Error("Could not read file"));
    r.readAsText(file);
  });
}

// ---------- QUANTUM VAULT keyfile ----------
export interface VaultKeyfile {
  version: 1;
  kind: "agorand-vault-key";
  /** 32-byte WOTS seed, hex. NEVER sent to the server. */
  seedHex: string;
  keyIndex: number;
  coin: { id: string | null; name: string; ticker: string };
  /** Optional superposition seed (hex) — keep it to independently verify the collapse commitment. */
  superpositionSeedHex?: string;
  createdAt: string;
}

const HEX64 = /^[0-9a-f]{64}$/i;

export function parseKeyfile(text: string): VaultKeyfile {
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    throw new Error("Keyfile is not valid JSON");
  }
  if (typeof v !== "object" || v === null) throw new Error("Keyfile is malformed");
  const o = v as Record<string, unknown>;
  if (o.version !== 1) throw new Error("Unsupported keyfile version");
  if (typeof o.seedHex !== "string" || !HEX64.test(o.seedHex)) throw new Error("Keyfile seed is missing or invalid");
  if (typeof o.keyIndex !== "number" || !Number.isInteger(o.keyIndex) || o.keyIndex < 0) throw new Error("Keyfile keyIndex is invalid");
  const coin = (typeof o.coin === "object" && o.coin !== null ? o.coin : {}) as Record<string, unknown>;
  return {
    version: 1,
    kind: "agorand-vault-key",
    seedHex: o.seedHex.toLowerCase(),
    keyIndex: o.keyIndex,
    coin: {
      id: typeof coin.id === "string" ? coin.id : null,
      name: typeof coin.name === "string" ? coin.name : "",
      ticker: typeof coin.ticker === "string" ? coin.ticker : "",
    },
    superpositionSeedHex: typeof o.superpositionSeedHex === "string" ? o.superpositionSeedHex : undefined,
    createdAt: typeof o.createdAt === "string" ? o.createdAt : new Date().toISOString(),
  };
}

export const keyfileName = (k: VaultKeyfile) =>
  `agorand-vault-${(k.coin.ticker || "coin").toLowerCase().replace(/[^a-z0-9]/g, "")}-key${k.keyIndex}.json`;
