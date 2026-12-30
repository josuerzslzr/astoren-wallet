import { Logger, type INestApplication } from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";
import { runWithContext } from "./request-context.service.js";
import {
  formatTraceparent,
  newTraceId,
  parseTraceparent,
} from "./traceparent.js";

const logger = new Logger("platform");

/**
 * Global route prefix of wallet-api (Story 1.3, CAP-5). Ingress routes `/api`
 * to wallet-api without rewriting it (dev's ALB cannot strip a prefix), so
 * the app serves `/api/...` itself. The probes stay unprefixed: the kubelet
 * calls them on the pod, and ingress does not route them.
 */
export const API_PREFIX = "api";
const UNPREFIXED_ROUTES = ["healthz", "readyz"];

/**
 * Applies the routing and per-request conventions of wallet-api: the `/api`
 * global prefix, and what must wrap every request, the ones rejected by the
 * body parser included: the correlation id (CAP-7) and the access line (CAP-8).
 *
 * Registered with `app.use()` before `init()`, so it runs ahead of the body
 * parsers Nest adds during `init()`; a Nest middleware would run after them
 * and miss an invalid-JSON request. Both `main.ts` and the tests call this.
 */
export function applyHttpConventions(app: INestApplication): void {
  app.setGlobalPrefix(API_PREFIX, { exclude: UNPREFIXED_ROUTES });
  app.use(requestScope);
}

/** Opens the request's correlation scope, sets `traceparent` and logs one access line. */
function requestScope(req: Request, res: Response, next: NextFunction): void {
  const correlationId =
    parseTraceparent(req.headers.traceparent) ?? newTraceId();
  const context = { correlationId };
  const startedAt = process.hrtime.bigint();
  res.setHeader("traceparent", formatTraceparent(correlationId));
  res.once("close", () => {
    const durationMs =
      Number((process.hrtime.bigint() - startedAt) / 1000n) / 1000;
    // Headers, query values and bodies are never logged (AD-24).
    runWithContext(context, () =>
      logger.log("request", {
        method: req.method,
        route: routeOf(req),
        // A connection closed before the response finished has no real
        // status (`statusCode` would still read the default 200).
        ...(res.writableFinished
          ? { status: res.statusCode }
          : { aborted: true }),
        durationMs,
      }),
    );
  });
  runWithContext(context, next);
}

/**
 * The catch-all route of the router Nest's Express adapter mounts at the
 * global prefix for unmatched paths (its 404 handler). Not a real route:
 * such requests log their path.
 */
const NOT_FOUND_PATTERN = "*path";

/** The matched route pattern, or the path without its query when no route matched. */
export function routeOf(req: Request): string {
  const pattern = (req.route as { path?: unknown } | undefined)?.path;
  return typeof pattern === "string" && pattern !== NOT_FOUND_PATTERN
    ? `${req.baseUrl}${pattern}`
    : req.originalUrl.split(/[?#]/)[0];
}
