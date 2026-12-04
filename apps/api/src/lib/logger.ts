import { Writable } from "node:stream";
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
  "HELIUS_API_KEY",
  "*.HELIUS_API_KEY",
  "*.secretKey",
  "req.headers.cookie",
  "req.headers.authorization",
  'res.headers["set-cookie"]',
];

/** Every value that must never reach a log line: the company secret (all encodings) and the Helius API key. */
export function redactionValues(): string[] {
  const out = secretRedactionValues();
  const helius = process.env.HELIUS_API_KEY?.trim();
  if (helius) out.push(helius);
  return out;
}

/** Replace any occurrence of a secret value inside a string. */
export function scrub(s: string, secrets = redactionValues()): string {
  let out = s;
  for (const v of secrets) if (v.length >= 8) out = out.split(v).join("[REDACTED]");
  return out;
}

type LoggerOpt = Exclude<NonNullable<FastifyServerOptions["logger"]>, boolean>;

/**
 * Scrubbing happens on the SERIALIZED line (destination stream), after pino's serializers: every secret value
 * (company secret in all encodings, Helius API key) is replaced, whatever object it was nested in.
 * (Scrubbing raw log arguments is unsafe: request objects are circular.)
 */
export function scrubbingStream(dest: NodeJS.WritableStream): NodeJS.WritableStream {
  return new Writable({
    write(chunk: Buffer | string, _enc, cb) {
      const line = typeof chunk === "string" ? chunk : chunk.toString("utf8");
      const secrets = redactionValues();
      dest.write(secrets.length ? scrub(line, secrets) : line);
      cb();
    },
  });
}

export function loggerOptions(opts: { level?: string; stream?: NodeJS.WritableStream } = {}): LoggerOpt {
  const base: LoggerOpt = {
    level: opts.level ?? process.env.LOG_LEVEL ?? "info",
    redact: { paths: REDACT_PATHS, censor: "[REDACTED]" },
  };
  (base as { stream?: NodeJS.WritableStream }).stream = scrubbingStream(opts.stream ?? process.stdout);
  return base;
}
