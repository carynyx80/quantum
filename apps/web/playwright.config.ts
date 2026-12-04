import { defineConfig, devices } from "@playwright/test";

const PORT = 3200;
export const E2E_API = "http://localhost:4999";

export default defineConfig({
  testDir: "./e2e",
  outputDir: "./e2e/.cache/results",
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : 3,
  timeout: 90_000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  use: {
    baseURL: `http://localhost:${PORT}`,
    trace: "retain-on-failure",
    actionTimeout: 15_000,
    navigationTimeout: 60_000,
  },
  projects: [
    { name: "desktop", use: { ...devices["Desktop Chrome"] } },
    { name: "mobile", use: { ...devices["Pixel 7"] } },
  ],
  webServer: {
    command: `pnpm exec next dev -p ${PORT}`,
    url: `http://localhost:${PORT}/app/docs`,
    reuseExistingServer: true,
    timeout: 180_000,
    env: {
      NEXT_PUBLIC_API_URL: E2E_API,
      NEXT_PUBLIC_WS_URL: "ws://localhost:4999/ws",
      NEXT_PUBLIC_RPC_URL: `${E2E_API}/rpc`,
      NEXT_PUBLIC_SOLANA_CLUSTER: "devnet",
      NEXT_TELEMETRY_DISABLED: "1",
      NEXT_DIST_DIR: ".next-e2e",
      NEXT_PUBLIC_E2E: "1",
    },
  },
});
