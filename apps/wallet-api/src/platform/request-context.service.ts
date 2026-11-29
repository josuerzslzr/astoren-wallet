import { AsyncLocalStorage } from "node:async_hooks";
import { newTraceId } from "./traceparent.js";

/** What is known about the current request or job, for its whole async scope. */
export interface RequestContext {
  /** W3C trace-id (32 hex), logged as `correlationId` (AD-24). */
  readonly correlationId: string;
}

const storage = new AsyncLocalStorage<RequestContext>();

/** The context of the current request or job scope, if any. */
export function currentContext(): RequestContext | undefined {
  return storage.getStore();
}

/** The correlation id of the current request or job scope, if any. */
export function currentCorrelationId(): string | undefined {
  return storage.getStore()?.correlationId;
}

/** Runs `fn` inside the given context. */
export function runWithContext<T>(context: RequestContext, fn: () => T): T {
  return storage.run(context, fn);
}

/**
 * Runs `fn` in a new scope with a fresh trace-id. Worker jobs (later stories)
 * open their scope with this, so their log lines carry their own correlation id.
 */
export function runWithNewTrace<T>(fn: () => T): T {
  return storage.run({ correlationId: newTraceId() }, fn);
}
