"use client";
import { type VaultWithdrawal, wots } from "@qubit/shared";
import { useWallet } from "@solana/wallet-adapter-react";
import bs58 from "bs58";
import Link from "next/link";
import { useState } from "react";
import { VaultSummary, WithdrawalRow } from "@/components/app/coin/VaultPanel";
import { useConfig } from "@/components/app/ConfigProvider";
import { CustodialNotice } from "@/components/app/Custodial";
import { IconAlert, IconDownload, IconUpload } from "@/components/app/Icons";
import { useSession } from "@/components/app/SessionProvider";
import { useToast } from "@/components/app/Toast";
import { Card, Empty, ErrorState, NeedWallet, PageHeader, SectionTitle, Skeleton } from "@/components/app/ui";
import { api, errorMessage, type VaultView } from "@/lib/api";
import { downloadJson, keyfileName, parseKeyfile, readFileText, type VaultKeyfile } from "@/lib/crypto";
import { formatMinutes, solToLamports, toBigInt, tokensToBase } from "@/lib/format";
import { useAsync, useNow } from "@/lib/hooks";
import { useTxRunner } from "@/lib/useTx";

function RequestWithdrawal({ vault, onDone }: { vault: VaultView; onDone: (w: VaultWithdrawal, nextPubkeyHash: string) => void }) {
  const [key, setKey] = useState<VaultKeyfile | null>(null);
  const [keyErr, setKeyErr] = useState<string | null>(null);
  const [asset, setAsset] = useState<"token" | "sol">("token");
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [rotated, setRotated] = useState<VaultKeyfile | null>(null);
  const [savedRotated, setSavedRotated] = useState(false);

  const onFile = async (f: File | undefined) => {
    setKey(null);
    setKeyErr(null);
    if (!f) return;
    try {
      const k = parseKeyfile(await readFileText(f));
      const hash = wots.toHex(wots.pubkeyHash(wots.fromHex(k.seedHex), k.keyIndex));
      if (hash !== vault.wotsPubkeyHash.toLowerCase()) {
        throw new Error(
          `This keyfile (key #${k.keyIndex}) doesn't match the vault's current key. Use the most recent keyfile you downloaded after your last withdrawal request.`,
        );
      }
      setKey(k);
    } catch (e) {
      setKeyErr(errorMessage(e));
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (!key) return setErr("Load your keyfile first.");
    const amt = asset === "sol" ? solToLamports(amount) : tokensToBase(amount);
    if (amt === null || amt <= 0n) return setErr("Enter a valid amount.");
    const bal = toBigInt(asset === "sol" ? vault.solBalanceLamports : vault.tokenBalance) ?? 0n;
    if (amt > bal) return setErr("Amount exceeds the vault balance.");
    setBusy(true);
    try {
      const seed = wots.fromHex(key.seedHex);
      const nextHash = wots.pubkeyHash(seed, key.keyIndex + 1);
      const vaultBytes = bs58.decode(vault.address);
      // nonce = the vault's withdrawal nonce (tracked by the AGORAND service)
      const nonce = BigInt(vault.withdrawalNonce);
      const msg = wots.withdrawalMessage(vaultBytes, nonce, amt, asset === "sol" ? 1 : 0, nextHash);
      const sig = wots.sign(seed, key.keyIndex, msg);
      const w = await api.vaultRequest(vault.coinId, {
        amount: amt.toString(),
        asset,
        wotsSignature: wots.toHex(sig),
        nextPubkeyHash: wots.toHex(nextHash),
      });
      const next: VaultKeyfile = { ...key, keyIndex: key.keyIndex + 1, coin: { ...key.coin, id: key.coin.id ?? vault.coinId }, createdAt: new Date().toISOString() };
      setRotated(next);
      setKey(null);
      setAmount("");
      onDone(w, wots.toHex(nextHash));
    } catch (e2) {
      setErr(errorMessage(e2));
    } finally {
      setBusy(false);
    }
  };

  if (rotated)
    return (
      <div className="surface p-5 !ring-[3px] !ring-fg" role="alert" data-testid="rotated-key">
        <p className="flex items-center gap-2 font-semibold"><IconAlert className="h-4 w-4" /> Your vault key rotated to #{rotated.keyIndex}</p>
        <p className="mt-1 text-sm text-ash-light">
          The previous key is now spent (one-time signature). Download the updated keyfile now — you need it for the next request.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <button
            className="btn-primary"
            onClick={() => {
              downloadJson(keyfileName(rotated), rotated);
              setSavedRotated(true);
            }}
            data-testid="download-rotated"
          >
            <IconDownload className="h-4 w-4" /> Download keyfile #{rotated.keyIndex}
          </button>
          <button className="btn-ghost" disabled={!savedRotated} onClick={() => setRotated(null)}>Done</button>
        </div>
      </div>
    );

  return (
    <form onSubmit={submit} className="space-y-3" data-testid="withdraw-form">
      <label className="flex min-h-[44px] cursor-pointer items-center gap-3 surface-quiet !rounded-2xl px-3 text-sm transition-colors hover:bg-fg/[0.04]">
        <IconUpload className="h-4 w-4" />
        <span className="flex-1">{key ? `Keyfile loaded · key #${key.keyIndex}` : "Load vault keyfile (.json, read locally)"}</span>
        <input type="file" accept="application/json,.json" className="sr-only" onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ""; }} />
      </label>
      {keyErr && <p className="flex items-start gap-2 text-sm font-semibold" role="alert"><IconAlert className="mt-0.5 h-4 w-4 shrink-0" />{keyErr}</p>}
      <div className="grid grid-cols-[120px_1fr] gap-2">
        <select className="input" value={asset} onChange={(e) => setAsset(e.target.value as "token" | "sol")} aria-label="Asset">
          <option value="token">Token</option>
          <option value="sol">SOL</option>
        </select>
        <input className="input font-mono" inputMode="decimal" placeholder="Amount" value={amount} onChange={(e) => setAmount(e.target.value)} aria-label="Amount" />
      </div>
      <p className="text-xs text-ash">
        Signed in your browser with a Winternitz one-time signature. The request becomes public immediately and executes after {formatMinutes(vault.timelockSeconds)}.
      </p>
      {err && <p className="flex items-start gap-2 text-sm font-semibold" role="alert"><IconAlert className="mt-0.5 h-4 w-4 shrink-0" />{err}</p>}
      <button className="btn-primary" disabled={busy || !key}>{busy ? "Signing…" : "Request withdrawal"}</button>
    </form>
  );
}

function VaultCard({ vault: initial }: { vault: VaultView }) {
  const [vault, setVault] = useState(initial);
  const [busy, setBusy] = useState<string | null>(null);
  const now = useNow(1000);
  const toast = useToast();
  const runTx = useTxRunner();
  const { config } = useConfig();
  const paused = config?.paused.global || config?.paused.payouts;

  const upsert = (w: VaultWithdrawal) => setVault((v) => ({ ...v, pendingWithdrawals: [w, ...v.pendingWithdrawals.filter((x) => x.id !== w.id)] }));
  const act = async (w: VaultWithdrawal, kind: "cancel" | "execute") => {
    setBusy(w.id);
    try {
      if (kind === "cancel") {
        await api.vaultCancel(vault.coinId, w.id);
        upsert({ ...w, status: "cancelled" });
        toast({ kind: "success", title: "Withdrawal cancelled" });
      } else {
        const resp = await api.vaultExecute(vault.coinId, w.id);
        const out = await runTx(resp, config?.mode !== "live");
        upsert({ ...w, ...resp, status: resp.status ?? "executed", signature: out.signature ?? resp.signature ?? null });
        toast({ kind: "success", title: "Withdrawal executed", body: out.simulated ? "Simulated (paper mode)." : undefined });
      }
    } catch (e) {
      toast({ kind: "error", title: `Couldn't ${kind}`, body: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <Card data-testid="vault-card">
      <SectionTitle right={<Link href={`/app/coin/${vault.coinId}`} className="text-xs underline underline-offset-2">Coin</Link>}>Vault</SectionTitle>
      <VaultSummary vault={vault} />
      <div className="mt-4 grid gap-4 lg:grid-cols-2">
        <div>
          <p className="label">Pending withdrawals</p>
          {vault.pendingWithdrawals.length === 0 ? (
            <p className="text-sm text-ash">None.</p>
          ) : (
            <ul className="space-y-2">
              {vault.pendingWithdrawals.map((w) => {
                const open = w.status === "pending" || w.status === "executable";
                const ready = now > 0 && Date.parse(w.executableAt) <= now;
                return (
                  <WithdrawalRow
                    key={w.id}
                    w={w}
                    now={now}
                    simulated={config?.mode !== "live"}
                    actions={
                      open && (
                        <span className="flex gap-1">
                          <button className="btn-ghost min-h-[40px] px-3 text-xs" disabled={busy === w.id} onClick={() => act(w, "cancel")}>Cancel</button>
                          <button
                            className="btn-primary min-h-[40px] px-3 text-xs"
                            disabled={!ready || busy === w.id || !!paused}
                            title={ready ? "Execute" : "Timelock has not passed yet"}
                            onClick={() => act(w, "execute")}
                          >
                            Execute
                          </button>
                        </span>
                      )
                    }
                  />
                );
              })}
            </ul>
          )}
        </div>
        <div>
          <p className="label">Request withdrawal</p>
          <RequestWithdrawal
            vault={vault}
            onDone={(w, next) => {
              upsert(w);
              // key rotated: the vault now expects the next one-time key
              setVault((v) => ({ ...v, wotsPubkeyHash: next, withdrawalNonce: v.withdrawalNonce + 1 }));
            }}
          />
        </div>
      </div>
    </Card>
  );
}

export default function VaultsPage() {
  const { publicKey } = useWallet();
  const { session } = useSession();
  // Profile (owner-only) lists created coins; each coin's vault is fetched individually.
  const wallet = session?.wallet ?? publicKey?.toBase58() ?? null;
  const { data, error, reload } = useAsync(async () => {
    const prof = await api.profile(wallet ?? "");
    const vaults = await Promise.all(prof.created.map((c) => api.coinVault(c.id)));
    return vaults.filter((v): v is VaultView => v !== null);
  }, session?.wallet ? `vaults:${session.wallet}` : null);
  const mine = data?.filter((v) => v.owner === wallet) ?? [];

  return (
    <div>
      <PageHeader eyebrow="WOTS-sealed" title="Vaults" subtitle="Your dev allocation and creator fees, sealed by a post-quantum Winternitz key and a public timelock." />
      <CustodialNotice topic="vault" className="mb-4" />
      {!wallet ? (
        <NeedWallet what="manage your vaults" />
      ) : !session ? (
        <Empty title="Sign in required" body="Sign the login message from the wallet menu to manage vaults." />
      ) : error ? (
        <ErrorState error={error} onRetry={reload} />
      ) : !data ? (
        <Skeleton className="h-[260px] w-full rounded-3xl" />
      ) : mine.length === 0 ? (
        <Empty title="No vaults" body="Launching a coin creates a quantum vault for your dev allocation.">
          <Link href="/app/launch" className="btn-primary">Launch a coin</Link>
        </Empty>
      ) : (
        <div className="space-y-6">{mine.map((v) => <VaultCard key={v.coinId} vault={v} />)}</div>
      )}
    </div>
  );
}
