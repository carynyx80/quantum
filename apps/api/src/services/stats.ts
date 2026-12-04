import type { PlatformStats } from "@qubit/shared";
import type { Ctx } from "../context.js";

export async function stats(ctx: Ctx): Promise<PlatformStats> {
  try {
    if (!(await ctx.store.ping())) throw new Error("store down");
    const [launches, filled, sealed] = await Promise.all([ctx.store.countCoins(), ctx.store.countFilledCommits(), ctx.store.sumSealedLamports()]);
    return {
      launches,
      // sniperBuysBlocked := number of superposition commits filled at the single clearing price,
      // i.e. buys that on a normal launch would have raced for the first block.
      sniperBuysBlocked: filled,
      fundsSealedLamports: sealed.toString(),
      source: ctx.store.kind === "prisma" ? "ok" : "degraded",
    };
  } catch {
    return { launches: null, sniperBuysBlocked: null, fundsSealedLamports: null, source: "down" };
  }
}
