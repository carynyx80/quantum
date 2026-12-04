import type { WsEvent } from "@qubit/shared";

export interface WsClient { send(data: string): void; readyState: number }

const replacer = (_k: string, v: unknown) => (typeof v === "bigint" ? v.toString() : v);

/** WebSocket broadcast hub. */
export class Hub {
  private clients = new Set<WsClient>();
  readonly sent: WsEvent[] = []; // last N events (diagnostics/tests)
  add(c: WsClient) { this.clients.add(c); }
  remove(c: WsClient) { this.clients.delete(c); }
  get size() { return this.clients.size; }
  broadcast(evt: WsEvent) {
    this.sent.push(evt);
    if (this.sent.length > 200) this.sent.shift();
    const msg = JSON.stringify(evt, replacer);
    for (const c of this.clients) {
      if (c.readyState === 1) {
        try { c.send(msg); } catch { this.clients.delete(c); }
      }
    }
  }
}
