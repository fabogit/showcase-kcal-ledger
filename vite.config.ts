import { cloudflare } from "@cloudflare/vite-plugin";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite-plus";

const isTest = Boolean(process.env.VITEST);

export default defineConfig({
  plugins: [react(), ...(isTest ? [] : [cloudflare()])],
  fmt: {
    ignorePatterns: [
      "dist/**",
      "coverage/**",
      ".wrangler/**",
      "worker-configuration.d.ts",
      ".agents/**",
      ".claude/**",
      "docs/**",
    ],
    semi: true,
    singleQuote: false,
    sortPackageJson: true,
  },
  lint: {
    ignorePatterns: [
      "dist/**",
      "coverage/**",
      ".wrangler/**",
      "worker-configuration.d.ts",
      ".agents/**",
      ".claude/**",
      "docs/**",
    ],
    plugins: ["eslint", "typescript", "oxc", "react", "jsx-a11y", "vitest"],
    options: {
      typeAware: true,
      typeCheck: true,
    },
    rules: {
      "no-console": ["warn", { allow: ["warn", "error"] }],
      "react/rules-of-hooks": "error",
      "react/exhaustive-deps": "warn",
    },
  },
  test: {
    environment: "jsdom",
    include: ["src/**/*.test.{ts,tsx}", "worker/**/*.test.ts", "shared/**/*.test.ts"],
    setupFiles: ["./src/test/setup.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.{ts,tsx}", "worker/**/*.ts", "shared/**/*.ts"],
      exclude: ["**/*.test.{ts,tsx}", "src/test/**", "worker/test/**", "**/*.d.ts"],
      reporter: ["text", "html"],
    },
  },
});
