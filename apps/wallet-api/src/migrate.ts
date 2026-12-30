import { Logger } from "@nestjs/common";
import {
  loadConfigOrExit,
  parseMigrateConfig,
} from "./platform/config.service.js";
import { runMigrate } from "./platform/database/migrate.service.js";
import { JsonLogger } from "./platform/json-logger.service.js";

/**
 * migrate runnable: the one-shot migration process run by the migration Job
 * before any rollout (AD-23, database-and-deploy.md § migrate.js). Not an
 * HTTP server; exits 0 when the database is at the latest schema, 1 on any
 * failure (already logged by `runMigrate`).
 */
async function main(): Promise<never> {
  // Fails fast, exit 1, naming the bad variable (AD-25).
  const config = loadConfigOrExit(() => parseMigrateConfig(process.env));
  const logger = new JsonLogger(config.LOG_LEVEL);
  // No Nest app here: route the static Logger (pool errors) through JSON too.
  Logger.overrideLogger(logger);
  try {
    await runMigrate(config, logger);
    process.exit(0);
  } catch {
    process.exit(1);
  }
}
await main();
