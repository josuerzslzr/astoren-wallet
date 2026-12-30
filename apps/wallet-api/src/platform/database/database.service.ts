import {
  Injectable,
  Logger,
  type BeforeApplicationShutdown,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
  type OnModuleInit,
} from "@nestjs/common";
import type { Pool } from "pg";
import { DataSource } from "typeorm";
import type { PostgresDriver } from "typeorm/driver/postgres/PostgresDriver.js";
import { HealthService } from "../health.service.js";

const logger = new Logger("platform");

/** Delay before the second connection attempt; doubles up to the cap. */
export const RETRY_FIRST_DELAY_MS = 1_000;
export const RETRY_MAX_DELAY_MS = 10_000;

/** Timeout of the `database` readiness check. */
export const DATABASE_CHECK_TIMEOUT_MS = 2_000;

/**
 * Connects the app-role DataSource in the background (CAP-6). The DataSource
 * uses `manualInitialization`, so boot never waits on PostgreSQL: a missing
 * database is a readiness failure, never a boot or liveness failure.
 *
 * - After bootstrap, `initialize()` is tried at once, then again after 1 s,
 *   doubling to 10 s, until it succeeds or shutdown begins.
 * - The `database` check fails until the DataSource is initialized, and
 *   afterwards whenever `SELECT 1` fails. The pg pool reconnects by itself
 *   once the server answers again, so readiness recovers without a restart.
 * - Every app-role query, initialization included, is capped by
 *   `QUERY_TIMEOUT_MS`, so an attempt that goes silent after authentication
 *   fails and is retried instead of hanging.
 * - Shutdown: retries stop in `beforeApplicationShutdown` (before the HTTP
 *   drain); `onApplicationShutdown` (after it) awaits an attempt still in
 *   flight and destroys the DataSource if it ended up initialized. The
 *   `@nestjs/typeorm` core module only destroys an initialized DataSource,
 *   so an attempt finishing during shutdown would otherwise leak its pool.
 */
@Injectable()
export class DatabaseService
  implements
    OnModuleInit,
    OnApplicationBootstrap,
    BeforeApplicationShutdown,
    OnApplicationShutdown
{
  private stopped = false;
  private attempt = 0;
  private timer?: NodeJS.Timeout;
  private inFlight?: Promise<void>;

  constructor(
    private readonly dataSource: DataSource,
    private readonly health: HealthService,
  ) {}

  /** Whether the DataSource is connected (its pool may still be failing). */
  get isInitialized(): boolean {
    return this.dataSource.isInitialized;
  }

  onModuleInit(): void {
    this.health.register({
      name: "database",
      check: () => this.check(),
      timeoutMs: DATABASE_CHECK_TIMEOUT_MS,
    });
  }

  onApplicationBootstrap(): void {
    this.connect();
  }

  beforeApplicationShutdown(): void {
    this.stopped = true;
    clearTimeout(this.timer);
  }

  async onApplicationShutdown(): Promise<void> {
    this.stopped = true;
    clearTimeout(this.timer);
    await this.inFlight;
    if (this.dataSource.isInitialized) await this.dataSource.destroy();
  }

  private async check(): Promise<void> {
    if (!this.dataSource.isInitialized) {
      throw new Error("database not connected yet");
    }
    // Straight on the pool, to release a failed client with its error: pg-pool
    // then removes it. TypeORM releases without the error, so a client whose
    // query timed out on a silent connection would be handed out again.
    const pool = (this.dataSource.driver as PostgresDriver).master as Pool;
    const client = await pool.connect();
    // A checked-out client emits `error` when its socket dies; the query
    // rejects as well, so the event itself needs no handling.
    const ignore = () => undefined;
    client.on("error", ignore);
    try {
      await client.query("SELECT 1");
      client.release();
    } catch (error) {
      client.release(error instanceof Error ? error : new Error(String(error)));
      throw error;
    } finally {
      client.off("error", ignore);
    }
  }

  private connect(): void {
    if (this.stopped || this.dataSource.isInitialized) return;
    this.attempt += 1;
    const attempt = this.attempt;
    this.inFlight = this.dataSource.initialize().then(
      () => {
        logger.log("database connected", { attempt });
      },
      (error: unknown) => {
        // Only the message: a driver error can carry connection details.
        logger.warn("database connection failed", {
          attempt,
          reason: error instanceof Error ? error.message : String(error),
        });
        this.scheduleRetry(attempt);
      },
    );
  }

  private scheduleRetry(attempt: number): void {
    if (this.stopped) return;
    const delay = Math.min(
      RETRY_FIRST_DELAY_MS * 2 ** (attempt - 1),
      RETRY_MAX_DELAY_MS,
    );
    this.timer = setTimeout(() => this.connect(), delay).unref();
  }
}
