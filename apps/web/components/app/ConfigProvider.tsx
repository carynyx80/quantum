"use client";
import type { PlatformConfig } from "@qubit/shared";
import { createContext, useContext } from "react";
import { api } from "@/lib/api";
import { useAsync } from "@/lib/hooks";

interface ConfigCtx { config: PlatformConfig | undefined; error: unknown; loading: boolean; reload: () => void }
const Ctx = createContext<ConfigCtx>({ config: undefined, error: null, loading: true, reload: () => {} });
export const useConfig = () => useContext(Ctx);

export function ConfigProvider({ children }: { children: React.ReactNode }) {
  const { data, error, loading, reload } = useAsync(() => api.config(), "config");
  return <Ctx.Provider value={{ config: data, error, loading, reload }}>{children}</Ctx.Provider>;
}
