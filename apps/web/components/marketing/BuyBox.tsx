import { PUMP_URL, TOKEN_MINT } from "@/lib/env";
import { ContractAddress } from "./ContractAddress";

/** "Buy $qAGORAND" box linking to the token on pump.fun. */
export function BuyBox() {
  return (
    <section id="buy" aria-labelledby="buy-title" className="relative isolate scroll-mt-28 px-5 pb-10 pt-4 sm:px-8">
      <div className="mx-auto max-w-6xl">
        <div className="surface overflow-hidden" data-testid="buy-box">
          <div className="flex flex-col gap-6 p-6 sm:p-8 md:flex-row md:items-end md:justify-between">
            <div className="min-w-0">
              <p className="label font-mono">Live on pump.fun</p>
              <h2 id="buy-title" className="mt-3 font-display text-3xl font-semibold leading-none tracking-tightest sm:text-5xl">
                Buy $qAGORAND
              </h2>
              <ContractAddress className="mt-5" />
            </div>
            <a
              href={PUMP_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="btn-primary min-h-[60px] shrink-0 cursor-pointer px-10 text-lg"
              aria-label={`Buy $qAGORAND on pump.fun (${TOKEN_MINT})`}
            >
              Buy on pump.fun ↗
            </a>
          </div>
        </div>
        <p className="mt-3 text-xs text-ash">Always check the contract address. Agorand is in beta and unaudited. Not financial advice.</p>
      </div>
    </section>
  );
}
