#!/bin/sh
# Production entrypoint (Docker CMD / Railway). Runs from apps/api.
# 1) apply the Prisma schema (non-destructive `db push`; fails loudly instead of starting on a stale schema)
# 2) start the API on $PORT (default 4000)
set -e
cd "$(dirname "$0")/.."
if [ -n "$DATABASE_URL" ]; then
  echo "prisma db push --skip-generate"
  ./node_modules/.bin/prisma db push --skip-generate
else
  echo "DATABASE_URL unset: starting with the in-memory store (live mode will be refused)"
fi
exec node dist/index.js
