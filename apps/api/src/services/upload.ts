import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Ctx } from "../context.js";
import { HttpError } from "../lib/util.js";

export const metaSchema = z.object({
  name: z.string().max(32).default(""),
  symbol: z.string().max(10).default(""),
  description: z.string().max(1000).default(""),
  socials: z.object({ x: z.string().optional(), telegram: z.string().optional(), website: z.string().optional() }).partial().default({}),
}).passthrough();

const ALLOWED = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/svg+xml"]);
const MAX_FILES = 500;

/** Paper-mode local file store (memory, bounded). */
export class LocalFiles {
  private files = new Map<string, { mime: string; data: Buffer }>();
  put(mime: string, data: Buffer): string {
    if (this.files.size >= MAX_FILES) {
      const first = this.files.keys().next().value;
      if (first) this.files.delete(first);
    }
    const id = randomUUID();
    this.files.set(id, { mime, data });
    return id;
  }
  get(id: string) { return this.files.get(id) ?? null; }
}

export async function handleUpload(ctx: Ctx, files: LocalFiles, image: { mime: string; data: Buffer; filename: string }, metaRaw: unknown): Promise<{ imageUrl: string; metadataUri: string }> {
  if (!ALLOWED.has(image.mime)) throw new HttpError(400, "bad_image", "unsupported image type");
  const meta = metaSchema.parse(metaRaw ?? {});
  if (ctx.config.pinataJwt) {
    const fd = new FormData();
    fd.append("file", new Blob([image.data], { type: image.mime }), image.filename || "image");
    const r1 = await ctx.fetch("https://api.pinata.cloud/pinning/pinFileToIPFS", { method: "POST", headers: { Authorization: `Bearer ${ctx.config.pinataJwt}` }, body: fd });
    if (!r1.ok) throw new HttpError(502, "pinata_failed", "image pin failed");
    const h1 = z.object({ IpfsHash: z.string() }).parse(await r1.json()).IpfsHash;
    const imageUrl = `https://gateway.pinata.cloud/ipfs/${h1}`;
    const json = { ...meta, image: imageUrl, extensions: meta.socials };
    const r2 = await ctx.fetch("https://api.pinata.cloud/pinning/pinJSONToIPFS", {
      method: "POST", headers: { Authorization: `Bearer ${ctx.config.pinataJwt}`, "Content-Type": "application/json" },
      body: JSON.stringify({ pinataContent: json, pinataMetadata: { name: `${meta.symbol || "qubit"}-metadata.json` } }),
    });
    if (!r2.ok) throw new HttpError(502, "pinata_failed", "metadata pin failed");
    const h2 = z.object({ IpfsHash: z.string() }).parse(await r2.json()).IpfsHash;
    return { imageUrl, metadataUri: `https://gateway.pinata.cloud/ipfs/${h2}` };
  }
  if (ctx.config.mode === "live") throw new HttpError(503, "storage_unavailable", "storage unavailable");
  // paper mode without Pinata: serve locally (clearly local URLs)
  const imgId = files.put(image.mime, image.data);
  const imageUrl = `${ctx.config.publicUrl}/v1/files/${imgId}`;
  const metaId = files.put("application/json", Buffer.from(JSON.stringify({ ...meta, image: imageUrl })));
  return { imageUrl, metadataUri: `${ctx.config.publicUrl}/v1/files/${metaId}` };
}
