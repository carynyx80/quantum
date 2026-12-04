import type { Config } from "tailwindcss";
// BLACK + ASH ONLY. Do not add other colors.
const config: Config = {
  content: ["./app/**/*.{ts,tsx}", "./components/**/*.{ts,tsx}", "./lib/**/*.{ts,tsx}"],
  theme: {
    colors: {
      transparent: "transparent",
      current: "currentColor",
      black: "#0A0A0A",
      ink: "#111111",
      graphite: "#1C1C1C",
      ash: "#8A8A8A",
      "ash-light": "#BDBDBD",
      fg: "#EDEDED",
    },
    extend: {
      fontFamily: { display: ["var(--font-display)", "var(--font-sans)", "sans-serif"], sans: ["var(--font-sans)", "system-ui", "sans-serif"], mono: ["var(--font-mono)", "ui-monospace", "monospace"] },
      borderColor: { DEFAULT: "rgba(237,237,237,0.08)" },
      letterSpacing: { tightest: "-0.05em" },
    },
  },
  plugins: [],
};
export default config;
