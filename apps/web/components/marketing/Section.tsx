import type { ReactNode } from "react";
import { Reveal } from "./Reveal";
import { SimField, type SimVariant } from "./SimField";

/**
 * A homepage section as a live experiment: copy floats over a full-bleed simulation,
 * with the explanatory visual hanging in a quiet, chrome-less stage.
 */
export function Section({
  id,
  eyebrow,
  title,
  body,
  children,
  sim,
  reverse = false,
}: {
  id: string;
  eyebrow: string;
  title: string;
  body: ReactNode;
  children: ReactNode;
  sim: SimVariant;
  reverse?: boolean;
}) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="relative isolate scroll-mt-20 overflow-hidden px-5 py-28 sm:px-8 md:py-40">
      <SimField variant={sim} className="-z-10 opacity-90" />
      <div className={`mx-auto grid max-w-6xl items-center gap-12 md:grid-cols-2 md:gap-16 ${reverse ? "md:[&>*:first-child]:order-2" : ""}`}>
        <Reveal>
          <p className="label font-mono">{eyebrow}</p>
          <h2 id={`${id}-title`} className="mt-3 font-display text-4xl font-semibold leading-[1.0] tracking-tightest text-fg sm:text-5xl md:text-6xl">
            {title}
          </h2>
          <div className="mt-6 max-w-md space-y-4 text-base leading-relaxed text-ash-light">{body}</div>
        </Reveal>
        <Reveal delay={0.1}>{children}</Reveal>
      </div>
    </section>
  );
}

/** Fixed-aspect, chrome-less stage so nothing shifts while animating. */
export function Stage({ children, label }: { children: ReactNode; label: string }) {
  return (
    <figure className="surface-quiet relative aspect-[4/3] w-full overflow-hidden bg-black/20 backdrop-blur-[2px]" aria-label={label}>
      {children}
    </figure>
  );
}
