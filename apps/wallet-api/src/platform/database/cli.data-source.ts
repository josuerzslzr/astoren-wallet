import { join } from "node:path";
import { DataSource } from "typeorm";
import { parseMigrateConfig } from "../config.service.js";
import { createDataSourceOptions } from "./data-source.service.js";

/**
 * The DataSource the TypeORM CLI loads (`pnpm migration:generate`), compiled
 * to `dist/platform/database/cli.data-source.js`. Connects as master with the
 * variables of `apps/wallet-api/.env`, through the shared options factory.
 * Developer tooling only: no runnable imports it.
 */
process.loadEnvFile(join(import.meta.dirname, "../../../.env"));

export default new DataSource(
  createDataSourceOptions(parseMigrateConfig(process.env), { as: "master" }),
);
