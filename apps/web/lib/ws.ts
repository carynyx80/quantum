"use client";
import type { WsEvent } from "@qubit/shared";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { WS_URL } from "./env";

export type WsStatus = "idle" | "connecting" | "open" | "closed";
type Listener = (e: WsEvent) => void;

const WS_TYPES = new Set<WsEvent["type"]>([
  "coin.created",
  "coin.updated",
  "batch.updated",
  "batch.collapsed",
  "trade",
  "vault.withdrawal",
  "stats",
]);

function parseEvent(raw: unknown): WsEvent | null {
  if (typeof raw !== "string") return null;
  try {
    const v: unknown = JSON.parse(raw);
    if (typeof v === "object" && v !== null && "type" in v && typeof v.type === "string" && WS_TYPES.has(v.type as WsEvent["type"])) {
      return v as WsEvent;
    }
  } catch {
    /* ignore malformed frames */
  }
  return null;
}

/** One shared socket per tab, ref-counted by subscribers, reconnecting with capped exponential backoff + jitter. */
class WsHub {
  private ws: WebSocket | null = null;
  private listeners = new Set<Listener>();
  private statusListeners = new Set<() => void>();
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  status: WsStatus = "idle";

  private setStatus(s: WsStatus) {
    this.status = s;
    this.statusListeners.forEach((l) => l());
  }

  subscribe(l: Listener): () => void {
    this.listeners.add(l);
    this.ensure();
    return () => {
      this.listeners.delete(l);
      if (this.listeners.size === 0) this.shutdown();
    };
  }

  onStatus(l: () => void): () => void {
    this.statusListeners.add(l);
    return () => this.statusListeners.delete(l);
  }

  private ensure() {
    if (typeof window === "undefined" || this.ws || this.timer) return;
    this.connect();
  }

  private connect() {
    this.timer = null;
    if (this.listeners.size === 0) return;
    this.setStatus("connecting");
    let ws: WebSocket;
    try {
      ws = new WebSocket(WS_URL);
    } catch {
      this.schedule();
      return;
    }
    this.ws = ws;
    ws.onopen = () => {
      this.attempt = 0;
      this.setStatus("open");
    };
    ws.onmessage = (m) => {
      const e = parseEvent(m.data);
      if (e) this.listeners.forEach((l) => l(e));
    };
    ws.onclose = () => {
      if (this.ws === ws) this.ws = null;
      this.setStatus("closed");
      this.schedule();
    };
    ws.onerror = () => {
      /* onclose follows; no console noise */
    };
  }

  private schedule() {
    if (this.listeners.size === 0 || this.timer) return;
    const base = Math.min(30_000, 1000 * 2 ** this.attempt);
    this.attempt += 1;
    this.timer = setTimeout(() => this.connect(), base / 2 + Math.random() * (base / 2));
  }

  private shutdown() {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      ws.onclose = null;
      ws.onmessage = null;
      if (ws.readyState === WebSocket.CONNECTING) ws.onopen = () => ws.close();
      else ws.close();
    }
    this.attempt = 0;
    this.setStatus("idle");
  }
}

let hub: WsHub | null = null;
const getHub = () => (hub ??= new WsHub());

/** Subscribe to typed WS events. Handler identity may change freely. */
export function useWsEvents(handler: (e: WsEvent) => void, enabled = true): void {
  const ref = useRef(handler);
  useEffect(() => {
    ref.current = handler;
  });
  useEffect(() => {
    if (!enabled) return;
    return getHub().subscribe((e) => ref.current(e));
  }, [enabled]);
}

export function useWsStatus(): WsStatus {
  return useSyncExternalStore(
    (cb) => getHub().onStatus(cb),
    () => getHub().status,
    () => "idle",
  );
}
