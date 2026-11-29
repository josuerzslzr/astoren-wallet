import { Injectable, Logger } from "@nestjs/common";
import type {
  CheckResult,
  LivenessBody,
  ReadinessBody,
  ReadinessCheck,
} from "./health.types.js";
import { ShutdownService } from "./shutdown.service.js";

const logger = new Logger("platform");

/** The readiness body once shutdown has begun. */
function shuttingDown(): ReadinessBody {
  return {
    status: "not_ready",
    checks: [{ name: "shutdown", ok: false, error: "shutting down" }],
  };
}

/**
 * Liveness and readiness of a runnable (CAP-9). Checks register here (Story
 * 1.3 adds `database`); `/readyz` on wallet-api and the worker's probe server
 * both answer from `readiness()`.
 */
@Injectable()
export class HealthService {
  private readonly checks: ReadinessCheck[] = [];

  constructor(private readonly shutdown: ShutdownService) {}

  register(check: ReadinessCheck): void {
    if (this.checks.some((c) => c.name === check.name)) {
      throw new Error(`Readiness check "${check.name}" is already registered`);
    }
    this.checks.push(check);
  }

  liveness(): LivenessBody {
    return { status: "ok" };
  }

  /**
   * Runs every check concurrently, each bounded by its own timeout. Not ready
   * once shutdown has begun, checked again after the checks, since shutdown
   * can begin while one is pending.
   */
  async readiness(): Promise<ReadinessBody> {
    if (this.shutdown.isShuttingDown) return shuttingDown();
    const checks = await Promise.all(this.checks.map(runCheck));
    if (this.shutdown.isShuttingDown) return shuttingDown();
    return {
      status: checks.every((c) => c.ok) ? "ready" : "not_ready",
      checks,
    };
  }
}

async function runCheck(check: ReadinessCheck): Promise<CheckResult> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new CheckTimeout()), check.timeoutMs);
  });
  try {
    await Promise.race([check.check(), timeout]);
    return { name: check.name, ok: true };
  } catch (error) {
    // `/readyz` is unauthenticated: the body gets a fixed word, the real
    // reason goes to the log only.
    const timedOut = error instanceof CheckTimeout;
    logger.warn("readiness check failed", {
      check: check.name,
      reason: timedOut
        ? `timeout after ${check.timeoutMs} ms`
        : error instanceof Error
          ? error.message
          : String(error),
    });
    return {
      name: check.name,
      ok: false,
      error: timedOut ? "timeout" : "failed",
    };
  } finally {
    clearTimeout(timer);
  }
}

class CheckTimeout extends Error {}
