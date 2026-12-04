"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { isAbort } from "./api";

export interface AsyncState<T> {
  data: T | undefined;
  error: unknown;
  loading: boolean;
  reload: () => void;
  setData: React.Dispatch<React.SetStateAction<T | undefined>>;
}

/** Fetch on mount / when `key` changes. Pass key=null to skip. */
export function useAsync<T>(fn: (signal: AbortSignal) => Promise<T>, key: string | null): AsyncState<T> {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<unknown>(null);
  const [loading, setLoading] = useState<boolean>(key !== null);
  const [nonce, setNonce] = useState(0);
  const fnRef = useRef(fn);
  useEffect(() => {
    fnRef.current = fn;
  });

  const lastKey = useRef<string | null>(key);
  useEffect(() => {
    // new resource -> drop stale data; a plain reload() keeps showing the current data
    if (lastKey.current !== key) {
      lastKey.current = key;
      setData(undefined);
    }
    if (key === null) {
      setLoading(false);
      return;
    }
    const ctrl = new AbortController();
    setLoading(true);
    setError(null);
    fnRef
      .current(ctrl.signal)
      .then((d) => {
        if (!ctrl.signal.aborted) setData(d);
      })
      .catch((e: unknown) => {
        if (!ctrl.signal.aborted && !isAbort(e)) setError(e);
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    return () => ctrl.abort();
  }, [key, nonce]);

  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { data, error, loading, reload, setData };
}

/** Re-renders every `ms` with the current time (client only; 0 on server render). */
export function useNow(ms = 1000): number {
  const [now, setNow] = useState(0);
  useEffect(() => {
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(t);
  }, [ms]);
  return now;
}

export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function useMounted(): boolean {
  const [m, setM] = useState(false);
  useEffect(() => setM(true), []);
  return m;
}

export const storage = {
  get(key: string, session = false): string | null {
    try {
      return (session ? window.sessionStorage : window.localStorage).getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string, session = false): void {
    try {
      (session ? window.sessionStorage : window.localStorage).setItem(key, value);
    } catch {
      /* storage unavailable (private mode / quota) */
    }
  },
  remove(key: string, session = false): void {
    try {
      (session ? window.sessionStorage : window.localStorage).removeItem(key);
    } catch {
      /* ignore */
    }
  },
  /**
   * Read `key`; if absent, read the pre-rename `legacyKey` (AGORAND → AGORAND) once, move it to `key`
   * and drop the legacy entry. Keeps in-flight launch drafts / idempotency keys so nothing is paid twice.
   */
  getMigrated(key: string, legacyKey: string, session = false): string | null {
    const v = storage.get(key, session);
    if (v !== null) return v;
    const old = storage.get(legacyKey, session);
    if (old === null) return null;
    storage.set(key, old, session);
    storage.remove(legacyKey, session);
    return old;
  },
};
