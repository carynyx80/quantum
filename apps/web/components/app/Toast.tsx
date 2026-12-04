"use client";
import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";
import { IconAlert, IconCheck, IconInfo, IconX } from "./Icons";

export type ToastKind = "error" | "success" | "info";
export interface ToastInput { kind?: ToastKind; title: string; body?: string; action?: { label: string; href: string } }
interface ToastItem extends ToastInput { id: number; kind: ToastKind }

const Ctx = createContext<(t: ToastInput) => void>(() => {});
export const useToast = () => useContext(Ctx);

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const seq = useRef(0);
  const dismiss = useCallback((id: number) => setItems((xs) => xs.filter((x) => x.id !== id)), []);
  const push = useCallback(
    (t: ToastInput) => {
      const id = ++seq.current;
      setItems((xs) => [...xs.slice(-3), { ...t, kind: t.kind ?? "info", id }]);
      setTimeout(() => dismiss(id), t.kind === "error" ? 8000 : 5000);
    },
    [dismiss],
  );
  const value = useMemo(() => push, [push]);
  return (
    <Ctx.Provider value={value}>
      {children}
      <div className="pointer-events-none fixed bottom-4 right-4 z-[80] flex w-[min(92vw,360px)] flex-col gap-2" aria-live="polite" role="status">
        {items.map((t) => (
          <div
            key={t.id}
            data-testid={`toast-${t.kind}`}
            className={`pointer-events-auto flex items-start gap-3 rounded-xl bg-ink/95 p-3 text-sm shadow-2xl backdrop-blur ${
              t.kind === "error" ? "border-2 border-fg" : "border border-fg/15"
            }`}
          >
            <span className="mt-0.5 shrink-0">
              {t.kind === "error" ? <IconAlert className="h-4 w-4" /> : t.kind === "success" ? <IconCheck className="h-4 w-4" /> : <IconInfo className="h-4 w-4 text-ash" />}
            </span>
            <div className="min-w-0 flex-1">
              <p className={t.kind === "error" ? "font-semibold" : "font-medium"}>{t.title}</p>
              {t.body && <p className="mt-0.5 break-words text-ash">{t.body}</p>}
              {t.action && (
                <a href={t.action.href} target="_blank" rel="noreferrer" className="mt-1 inline-block underline underline-offset-2">
                  {t.action.label}
                </a>
              )}
            </div>
            <button aria-label="Dismiss" onClick={() => dismiss(t.id)} className="-m-2 grid h-9 w-9 shrink-0 place-items-center text-ash hover:text-fg">
              <IconX className="h-4 w-4" />
            </button>
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}
