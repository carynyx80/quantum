// Computes the on-chain Privacy Rings registry record (base64 account data) that the e2e test wallet would publish,
// using the real SDK derivation. Run as an ES module (the SDK is ESM-only): node privacy-record.mjs <seedHex>
import crypto from "node:crypto";
import { initializePoseidon, LocalKeys, MergeEncryptionScheme } from "@heliuslabs/spr";
import { bytes32, ed25519DerivationMessage } from "@heliuslabs/spr/keypair";
import { getAddressDecoder, getProgramDerivedAddress } from "@solana/kit";

const seed = Buffer.from(process.argv[2] ?? "07".repeat(32), "hex");
const priv = crypto.createPrivateKey({ key: Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), seed]), format: "der", type: "pkcs8" });
const pub = new Uint8Array(crypto.createPublicKey(priv).export({ format: "der", type: "spki" }).subarray(12));
const owner = getAddressDecoder().decode(pub);
const sig = new Uint8Array(crypto.sign(null, Buffer.from(ed25519DerivationMessage(bytes32(pub))), priv));
await initializePoseidon();
const never = async () => {
  throw new Error("not used");
};
const keys = LocalKeys.fromDerivationSeed({ solanaPublicKey: owner, derivationSeed: sig }, { prove: never, proveMerge: never, proveIndexed: never });
const address = keys.address();
const [pda, bump] = await getProgramDerivedAddress({
  programAddress: "regy3WAeRXMYuMYxr5iK3Bf9Arr3PcxGxyzAddbiqDQ",
  seeds: [new TextEncoder().encode("zolana/registry/v0"), pub],
});
const record = new Uint8Array(100);
record[0] = 1;
record.set(pub, 1);
record[33] = bump;
record.set(address.nullifierPublicKey, 34);
record.set(address.viewingPublicKey.toBytes(), 66);
record[99] = MergeEncryptionScheme.PoseidonCtrV1;
process.stdout.write(JSON.stringify({ owner, pda, data: Buffer.from(record).toString("base64") }));
