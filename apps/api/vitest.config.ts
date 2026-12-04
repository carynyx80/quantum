import { defineConfig } from "vitest/config";
export default defineConfig({
  test: { include: ["test/**/*.test.ts"], environment: "node", testTimeout: 20000, env: { NODE_ENV: "test", DATABASE_URL: "", REDIS_URL: "" } },
});
