import { QUBIT_TIERS } from "@qubit/shared";
import { Reveal } from "./Reveal";
import { ContractAddress } from "./ContractAddress";

const fmtTokens = (b: bigint) => new Intl.NumberFormat("en-US", { notation: "compact" }).format(Number(b / 1_000_000n));

export function Token() {
  return (
    <section id="token" aria-labelledby="token-title" className="relative isolate scroll-mt-28 px-5 py-28 sm:px-8 md:py-40">
      <div className="mx-auto max-w-6xl">
        <Reveal>
          <p className="label font-mono">$qAGORAND</p>
          <h2 id="token-title" className="mt-3 max-w-3xl font-display text-4xl font-semibold leading-[1.02] tracking-tightest sm:text-5xl md:text-6xl">
            The platform pays the people who hold it.
          </h2>
          <ContractAddress className="mt-8" />
        </Reveal>
        <div className="mt-12 grid gap-4 md:grid-cols-3">
          {[
            { t: "Holder share", d: "A cut of every platform fee streams to $qAGORAND holders, claimable in-app." },
            { t: "Buyback", d: "A fixed portion of fees buys $qAGORAND on the open market." },
            { t: "Reserve", d: "The remainder funds operations and a safety reserve." },
          ].map((c, i) => (
            <Reveal key={c.t} delay={i * 0.08}>
              <div className="surface h-full p-6">
                <h3 className="text-lg font-semibold tracking-tight">{c.t}</h3>
                <p className="mt-2 text-sm leading-relaxed text-ash-light">{c.d}</p>
              </div>
            </Reveal>
          ))}
        </div>
        <p className="mt-4 text-xs text-ash">Exact split is set in AGORAND platform config and shown live inside the app.</p>
        <Reveal className="mt-12">
          <div className="surface overflow-x-auto">
            <table className="w-full min-w-[480px] text-left text-sm">
              <caption className="sr-only">$qAGORAND holder tiers</caption>
              <thead className="text-ash">
                <tr className="border-b border-fg/[0.08]">
                  <th scope="col" className="label px-6 py-4 font-normal">Tier</th>
                  <th scope="col" className="label px-6 py-4 font-normal">Hold</th>
                  <th scope="col" className="label px-6 py-4 font-normal">Cheaper launches</th>
                  <th scope="col" className="label px-6 py-4 font-normal">Early commit access</th>
                </tr>
              </thead>
              <tbody>
                {QUBIT_TIERS.map((t) => (
                  <tr key={t.tier} className="border-b border-fg/[0.06] last:border-0">
                    <th scope="row" className="px-6 py-4 font-medium capitalize text-fg">{t.tier}</th>
                    <td className="px-6 py-4 font-mono tabular-nums text-ash-light">{fmtTokens(t.minBalance)}</td>
                    <td className="px-6 py-4 font-mono tabular-nums text-ash-light">−{t.launchDiscountBps / 100}%</td>
                    <td className="px-6 py-4 font-mono tabular-nums text-ash-light">+{t.earlyAccessSec}s</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Reveal>
      </div>
    </section>
  );
}
