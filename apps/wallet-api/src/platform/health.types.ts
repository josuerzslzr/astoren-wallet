/** A readiness check registered with `HealthService.register()`. */
export interface ReadinessCheck {
  /** Reported in the `/readyz` body, e.g. `database`. */
  readonly name: string;
  /** Resolves when ready; rejects (or exceeds `timeoutMs`) when not. */
  readonly check: () => Promise<void>;
  /** After this long the check counts as failed with `error: "timeout"`. */
  readonly timeoutMs: number;
}

/** One check's result in the `/readyz` body. */
export interface CheckResult {
  readonly name: string;
  readonly ok: boolean;
  /** `"timeout"` or `"failed"`; the real reason is only logged. */
  readonly error?: "timeout" | "failed" | "shutting down";
}

/** `/healthz` body. */
export interface LivenessBody {
  readonly status: "ok";
}

/** `/readyz` body: 200 when `ready`, 503 when `not_ready`. */
export interface ReadinessBody {
  readonly status: "ready" | "not_ready";
  readonly checks: CheckResult[];
}
