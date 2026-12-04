// Copies the IDL + TS types produced by `anchor build` (target/, gitignored) into ./idl
// so the integration tests and other workspace packages can import them without a build.
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
mkdirSync(join(root, "idl"), { recursive: true });
for (const [src, dst] of [
  ["target/idl/qubit.json", "idl/qubit.json"],
  ["target/types/qubit.ts", "idl/qubit.ts"],
]) {
  if (!existsSync(join(root, src))) {
    console.error(`missing ${src}; run anchor build first`);
    process.exit(1);
  }
  copyFileSync(join(root, src), join(root, dst));
  console.log(`synced ${dst}`);
}
