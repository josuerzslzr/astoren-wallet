import {
  Injectable,
  Logger,
  type BeforeApplicationShutdown,
  type INestApplicationContext,
  type OnApplicationShutdown,
  type OnModuleDestroy,
} from "@nestjs/common";
import { HttpAdapterHost } from "@nestjs/core";
import type { Server } from "node:http";

const logger = new Logger("platform");

/** Signals that start a graceful shutdown (the kubelet sends SIGTERM). */
export const SHUTDOWN_SIGNALS = ["SIGTERM", "SIGINT"] as const;

/** How long draining may take before the process is forced to exit 1 (AD-24). */
export const FORCED_EXIT_AFTER_MS = 30_000;

/** How often idle keep-alive sockets are closed while the HTTP server drains. */
const IDLE_SWEEP_MS = 25;

/**
 * Whether the runnable is shutting down; `/readyz` answers 503 once it is.
 * Also closes keep-alive sockets as they go idle during the HTTP drain.
 */
@Injectable()
export class ShutdownService
  implements OnModuleDestroy, BeforeApplicationShutdown, OnApplicationShutdown
{
  private shuttingDown = false;
  private idleSweep?: NodeJS.Timeout;

  constructor(private readonly adapterHost?: HttpAdapterHost) {}

  get isShuttingDown(): boolean {
    return this.shuttingDown;
  }

  /** Marks the runnable as shutting down. Idempotent. */
  begin(): void {
    this.shuttingDown = true;
  }

  /** Any close path (signal or `app.close()`) flips readiness before the HTTP drain. */
  onModuleDestroy(): void {
    this.begin();
  }

  /**
   * Runs just before Nest closes the HTTP server. `server.close()` closes the
   * sockets that are idle at that moment, but a keep-alive socket whose
   * request is still in flight stays open after its response until the
   * client or the keep-alive timeout closes it. Sweeping idle sockets until
   * the server has closed lets the drain end as soon as the last response
   * is sent.
   */
  beforeApplicationShutdown(): void {
    const server = this.adapterHost?.httpAdapter?.getHttpServer() as
      Server | undefined;
    if (!server || typeof server.closeIdleConnections !== "function") return;
    this.idleSweep = setInterval(
      () => server.closeIdleConnections(),
      IDLE_SWEEP_MS,
    ).unref();
  }

  onApplicationShutdown(): void {
    clearInterval(this.idleSweep);
  }
}

/**
 * Wires graceful shutdown on SIGTERM / SIGINT for a runnable (CAP-10):
 * readiness flips to 503 at once, then Nest's own shutdown sequence runs
 * (stop accepting, drain in-flight requests, lifecycle hooks) and exits 0.
 * An unref'd timer forces exit 1 if that takes longer than 30 s.
 */
export function enableGracefulShutdown(
  app: INestApplicationContext,
  forcedExitAfterMs = FORCED_EXIT_AFTER_MS,
): void {
  const state = app.get(ShutdownService);
  // Registered before Nest's own listeners, so it runs first.
  for (const signal of SHUTDOWN_SIGNALS) {
    process.once(signal, () => {
      logger.log("shutdown started", { signal });
      state.begin();
      setTimeout(() => {
        logger.error("shutdown timed out, forcing exit", {
          afterMs: forcedExitAfterMs,
        });
        process.exit(1);
      }, forcedExitAfterMs).unref();
    });
  }
  app.enableShutdownHooks([...SHUTDOWN_SIGNALS], { useProcessExit: true });
}
