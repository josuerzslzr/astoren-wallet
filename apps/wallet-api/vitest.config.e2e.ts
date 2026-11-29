import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: "./",
    include: ["test/**/*.e2e.test.ts"],
    // Config is required (AD-25): tests set it here, never from `.env`.
    // Tests that bind a port pick a free one and override PORT / HEALTH_PORT.
    env: {
      APP_ENV: "local",
      LOG_LEVEL: "info",
      PORT: "3000",
      HEALTH_PORT: "3001",
    },
  },
});
