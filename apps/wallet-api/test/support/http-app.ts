import type { INestApplication, ModuleMetadata } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import type { App } from "supertest/types.js";
import { AppModule } from "../../src/app.module.js";
import { DatabaseService } from "../../src/platform/database/database.service.js";
import { applyHttpConventions } from "../../src/platform/http-conventions.service.js";
import {
  JsonLogger,
  type LogLevelName,
} from "../../src/platform/json-logger.service.js";
import { waitFor } from "./processes.js";

export interface TestAppOptions {
  /** Extra metadata, e.g. test-only controllers, added next to `AppModule`. */
  extra?: ModuleMetadata;
  /** Use the JSON app logger at this level (for log assertions); off otherwise. */
  logLevel?: LogLevelName;
  /**
   * Wait until the DataSource has connected (the default), so `/readyz` and
   * DB-backed routes are ready. `false` returns right after `init()`, as a
   * real boot does.
   */
  waitForDatabase?: boolean;
}

/** wallet-api as `main.ts` wires it, minus the listener and the signal hooks. */
export async function createTestApp({
  extra = {},
  logLevel,
  waitForDatabase = true,
}: TestAppOptions = {}): Promise<INestApplication<App>> {
  const moduleRef = await Test.createTestingModule({
    ...extra,
    imports: [AppModule, ...(extra.imports ?? [])],
  }).compile();
  const app = moduleRef.createNestApplication<INestApplication<App>>({
    logger: logLevel ? new JsonLogger(logLevel) : false,
  });
  applyHttpConventions(app);
  await app.init();
  if (waitForDatabase) {
    const database = app.get(DatabaseService);
    try {
      await waitFor(
        () => database.isInitialized,
        15_000,
        "database connection",
      );
    } catch (error) {
      // Close what init() opened, so a failing test leaks nothing.
      await app.close();
      throw error;
    }
  }
  return app;
}
