import anchor from "@coral-xyz/anchor";
import type { BorshCoder as BorshCoderT } from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import idlJson from "../idl/qubit.json" with { type: "json" };
import { qubitIdl } from "../services/chain.js";

const { BN, BorshCoder, EventParser } = anchor;
type BNT = InstanceType<typeof BN>;

/** Events the indexer acts on (decoded with Anchor's EventParser/BorshCoder from the program IDL). */
export interface TradeEvent {
  name: "TradeEvent"; coin: string; mint: string; trader: string; isBuy: boolean; solAmount: bigint; tokenAmount: bigint; feeLamports: bigint;
  virtualSol: bigint; virtualToken: bigint; realSol: bigint; realToken: bigint; complete: boolean; timestamp: number;
}
export interface CollapsedEvent { name: "Collapsed"; coin: string; mint: string; seed: string; timestamp: number }
export interface WithdrawalRequestedEvent {
  name: "WithdrawalRequested"; vault: string; withdrawal: string; nonce: bigint; amount: bigint; asset: number;
  requestedAt: number; executableAt: number; nextPubkeyHash: string;
}
export interface WithdrawalDoneEvent { name: "WithdrawalExecuted" | "WithdrawalCancelled"; vault: string; withdrawal: string; nonce: bigint }
export type QubitEvent = TradeEvent | CollapsedEvent | WithdrawalRequestedEvent | WithdrawalDoneEvent;

const coders = new Map<string, { coder: BorshCoderT; parser: InstanceType<typeof EventParser> }>();
function get(programId: string) {
  let c = coders.get(programId);
  if (!c) {
    const coder = new BorshCoder(qubitIdl(new PublicKey(programId)));
    c = { coder, parser: new EventParser(new PublicKey(programId), coder) };
    coders.set(programId, c);
  }
  return c;
}

type Data = Record<string, unknown>;
const pk = (d: Data, k: string): string => { const v = d[k]; if (v instanceof PublicKey) return v.toBase58(); throw new Error(`bad ${k}`); };
const big = (d: Data, k: string): bigint => { const v = d[k]; if (BN.isBN(v)) return BigInt((v as BNT).toString()); if (typeof v === "number") return BigInt(v); throw new Error(`bad ${k}`); };
const num = (d: Data, k: string): number => Number(big(d, k));
const bool = (d: Data, k: string): boolean => d[k] === true;
const bytesHex = (d: Data, k: string): string => { const v = d[k]; if (Array.isArray(v)) return Buffer.from(v as number[]).toString("hex"); throw new Error(`bad ${k}`); };

function map(name: string, d: Data): QubitEvent | null {
  switch (name) {
    case "TradeEvent":
      return {
        name, coin: pk(d, "coin"), mint: pk(d, "mint"), trader: pk(d, "trader"), isBuy: bool(d, "is_buy"),
        solAmount: big(d, "sol_amount"), tokenAmount: big(d, "token_amount"), feeLamports: big(d, "fee_lamports"),
        virtualSol: big(d, "virtual_sol_reserves"), virtualToken: big(d, "virtual_token_reserves"),
        realSol: big(d, "real_sol_reserves"), realToken: big(d, "real_token_reserves"), complete: bool(d, "complete"), timestamp: num(d, "timestamp"),
      };
    case "Collapsed":
      return { name, coin: pk(d, "coin"), mint: pk(d, "mint"), seed: bytesHex(d, "seed"), timestamp: num(d, "timestamp") };
    case "WithdrawalRequested":
      return {
        name, vault: pk(d, "vault"), withdrawal: pk(d, "withdrawal"), nonce: big(d, "nonce"), amount: big(d, "amount"), asset: num(d, "asset"),
        requestedAt: num(d, "requested_at"), executableAt: num(d, "executable_at"), nextPubkeyHash: bytesHex(d, "next_pubkey_hash"),
      };
    case "WithdrawalExecuted":
    case "WithdrawalCancelled":
      return { name, vault: pk(d, "vault"), withdrawal: pk(d, "withdrawal"), nonce: big(d, "nonce") };
    default:
      return null; // other events (CoinCreated, Committed, FillClaimed, ...) are not indexed yet
  }
}

/** Decode QUBIT events emitted by `programId` (Anchor EventParser tracks the invoke stack). */
export function parseLogs(logs: string[], programId: string): QubitEvent[] {
  const out: QubitEvent[] = [];
  try {
    for (const e of get(programId).parser.parseLogs(logs)) {
      try {
        const ev = map(e.name, e.data as Data);
        if (ev) out.push(ev);
      } catch { /* malformed event: skip */ }
    }
  } catch { /* unparsable logs */ }
  return out;
}

/** Test/fixture helper: encode an event exactly as the program would log it ("Program data: <b64>"). */
export function encodeEvent(programId: string, name: string, data: Data): string {
  const def = (idlJson as unknown as { events: { name: string; discriminator: number[] }[] }).events.find((e) => e.name === name);
  if (!def) throw new Error(`unknown event ${name}`);
  return Buffer.concat([Buffer.from(def.discriminator), get(programId).coder.types.encode(name, data)]).toString("base64");
}
export { BN };
