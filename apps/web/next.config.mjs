/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // e2e runs use their own build dir so they never clobber the dev server's .next
  distDir: process.env.NEXT_DIST_DIR || ".next",
  transpilePackages: ["@qubit/shared"],
  images: { remotePatterns: [{ protocol: "https", hostname: "**" }] },
  webpack: (config) => {
    config.resolve.fallback = { ...config.resolve.fallback, fs: false, net: false, tls: false };
    config.externals.push("pino-pretty", "encoding");
    return config;
  },
};
export default nextConfig;
