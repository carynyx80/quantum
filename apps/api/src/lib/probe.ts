import net from "node:net";

/** Fast TCP reachability probe so we never hang at boot. */
export function tcpProbe(urlStr: string, timeoutMs = 1200): Promise<boolean> {
  return new Promise((resolve) => {
    let u: URL;
    try { u = new URL(urlStr); } catch { resolve(false); return; }
    const port = Number(u.port || (u.protocol.startsWith("redis") ? 6379 : u.protocol.startsWith("postgres") ? 5432 : 80));
    const sock = net.connect({ host: u.hostname, port });
    const done = (ok: boolean) => { sock.destroy(); resolve(ok); };
    sock.setTimeout(timeoutMs, () => done(false));
    sock.once("connect", () => done(true));
    sock.once("error", () => done(false));
  });
}
