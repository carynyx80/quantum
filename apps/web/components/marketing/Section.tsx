import type { ReactNode } from "react";
import { Reveal } from "./Reveal";

export function Section({
  id,
  eyebrow,
  title,
  body,
  children,
  reverse = false,
}: {
  id: string;
  eyebrow: string;
  title: string;
  body: ReactNode;
  children: ReactNode;
  reverse?: boolean;
}) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="scroll-mt-24 border-t border-fg/[0.06] px-5 py-24 sm:px-8 md:py-32">
      <div className={`mx-auto grid max-w-6xl items-center gap-12 md:grid-cols-2 md:gap-16 ${reverse ? "md:[&>*:first-child]:order-2" : ""}`}>
        <Reveal>
          <p className="label">{eyebrow}</p>
          <h2 id={`${id}-title`} className="mt-3 text-4xl font-semibold leading-[1.02] tracking-tightest text-fg sm:text-5xl md:text-6xl">
            {title}
          </h2>
          <div className="mt-6 max-w-md space-y-4 text-base leading-relaxed text-ash-light">{body}</div>
        </Reveal>
        <Reveal delay={0.1}>{children}</Reveal>
      </div>
    </section>
  );
}

/** Fixed-aspect glass stage for visuals so nothing shifts while animating. */
export function Stage({ children, label }: { children: ReactNode; label: string }) {
  return (
    <figure className="glass relative aspect-[4/3] w-full overflow-hidden" aria-label={label}>
      {children}
    </figure>
  );
}
