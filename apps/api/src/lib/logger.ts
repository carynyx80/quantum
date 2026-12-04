import type { FastifyServerOptions } from "fastify";
import { secretRedactionValues } from "../wallet/company.js";

export interface Log {
  info(obj: unknown, msg?: string): void;
  warn(obj: unknown, msg?: string): void;
  error(obj: unknown, msg?: string): void;
}

export const REDACT_PATHS = [
  "COMPANY_WALLET_SECRET_KEY",
  "*.COMPANY_WALLET_SECRET_KEY",
  "DEPLOYER_SECRET_KEY",
  "*.DEPLOYER_SECRET_KEY",
  "secretKey",
  "*.secretKey",
  "req.headers.cookie",
  "req.headers.authorization",
  'res.headers["set-cookie"]',
];

/** Replace any occurrence of a secret value inside a string. */
export function scrub(s: string, secrets = secretRedactionValues()): string {
  let out = s;
  for (const v of secrets) if (v.length >= 8) out = out.split(v).join("[REDACTED]");
  return out;
}

type LoggerOpt = Exclude<NonNullable<FastifyServerOptions["logger"]>, boolean>;

export function loggerOptions(opts: { level?: string; stream?: NodeJS.WritableStream } = {}): LoggerOpt {
  const base: LoggerOpt = {
    level: opts.level ?? process.env.LOG_LEVEL ?? "info",
    redact: { paths: REDACT_PATHS, censor: "[REDACTED]" },
    hooks: {
      logMethod(args, method) {
        const secrets = secretRedactionValues();
        const clean = secrets.length === 0 ? args : args.map((a) => (typeof a === "string" ? scrub(a, secrets) : a !== null && typeof a === "object" ? JSON.parse(scrub(JSON.stringify(a, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v)), secrets)) as unknown : a));
        method.apply(this, clean as Parameters<typeof method>);
      },
    },
  };
  if (opts.stream) (base as { stream?: NodeJS.WritableStream }).stream = opts.stream;
  return base;
}
