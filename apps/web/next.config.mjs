/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // e2e runs use their own build dir so they never clobber the dev server's .next
  distDir: process.env.NEXT_DIST_DIR || ".next",
  transpilePackages: ["@qubit/shared"],
  // Always inline NEXT_PUBLIC_E2E (an unset var is NOT inlined, which would leave the e2e-only privacy test-double
  // branch + chunk in production bundles). Only "1" enables it; every other build gets the literal "0" and the
  // minifier drops the branch and never emits lib/privacy/testEngine.
  env: { NEXT_PUBLIC_E2E: process.env.NEXT_PUBLIC_E2E === "1" ? "1" : "0" },
  // Same-origin API: /v1/* and /health are proxied to the Railway API so the session cookie is first-party.
  async rewrites() {
    const target = (process.env.API_PROXY_TARGET || "").replace(/\/+$/, "");
    if (!target) return [];
    return [
      { source: "/v1/:path*", destination: `${target}/v1/:path*` },
      { source: "/health", destination: `${target}/health` },
    ];
  },
  images: { remotePatterns: [{ protocol: "https", hostname: "**" }] },
  webpack: (config) => {
    config.resolve.fallback = { ...config.resolve.fallback, fs: false, net: false, tls: false };
    config.externals.push("pino-pretty", "encoding");
    // @heliuslabs/spr -> @lightprotocol/hasher.rs "browser-fat" inlines its wasm as base64 and always passes it to the
    // wasm-bindgen init. The generated fallback `new URL("*.wasm", import.meta.url)` is dead code, but webpack tries to
    // resolve it as an asset next to the bundle file (where it doesn't exist). Don't treat those URLs as assets.
    config.module.rules.push({
      test: /[\\/]@lightprotocol[\\/]hasher\.rs[\\/]dist[\\/]browser-fat[\\/]/,
      parser: { url: false },
    });
    return config;
  },
};
export default nextConfig;
