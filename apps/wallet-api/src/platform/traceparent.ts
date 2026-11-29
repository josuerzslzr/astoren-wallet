import { randomBytes } from "node:crypto";

/**
 * W3C Trace Context `traceparent` handling (AD-24): only version `00` is
 * accepted, and an all-zero trace-id or parent-id is invalid.
 */
const TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-[0-9a-f]{2}$/;
const ALL_ZERO = /^0+$/;

/** The trace-id of a valid `traceparent` header, or `undefined`. */
export function parseTraceparent(header: unknown): string | undefined {
  if (typeof header !== "string") return undefined;
  const match = TRACEPARENT.exec(header.trim());
  if (!match) return undefined;
  const [, traceId, parentId] = match;
  if (ALL_ZERO.test(traceId) || ALL_ZERO.test(parentId)) return undefined;
  return traceId;
}

/** A new random 32-hex trace-id. */
export function newTraceId(): string {
  return randomHex(16);
}

/** A `traceparent` for this service's span: same trace, new span-id, sampled. */
export function formatTraceparent(traceId: string): string {
  return `00-${traceId}-${randomHex(8)}-01`;
}

/** Random lowercase hex of `bytes` bytes, never all zeros. */
function randomHex(bytes: number): string {
  let hex: string;
  do hex = randomBytes(bytes).toString("hex");
  while (ALL_ZERO.test(hex));
  return hex;
}
