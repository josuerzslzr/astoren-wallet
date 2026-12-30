import { defineConfig } from "vitest/config";

export default defineConfig({
  // Resolves the path aliases declared in tsconfig.json, including the ones
  // added by `nest g library`. Requires Vite 8, which ships this option.
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: "./",
    include: ["test/**/*.test.ts"],
    // Config is required (AD-25): tests set it here, never from `.env`.
    // Tests that bind a port pick a free one and override PORT / HEALTH_PORT.
    // The DB_* values are placeholders: database.setup.ts points them at the
    // file's own database before any test runs.
    env: {
      APP_ENV: "local",
      LOG_LEVEL: "info",
      PORT: "3000",
      HEALTH_PORT: "3001",
      DB_HOST: "127.0.0.1",
      DB_PORT: "5432",
      DB_NAME: "placeholder",
      DB_USER: "placeholder",
      DB_PASSWORD: "placeholder",
    },
    // PostgreSQL 18 in Testcontainers, migrated once by dist/migrate.js (CAP-8).
    globalSetup: ["test/support/database.global.ts"],
    setupFiles: ["test/support/database.setup.ts"],
    // Pulling and starting the container on a cold machine takes a while.
    hookTimeout: 120_000,
  },
});
