import { SetMetadata } from "@nestjs/common";

export const RAW_RESPONSE = Symbol("platform:raw-response");

/**
 * Marks a route (or a controller) whose responses are not enveloped: neither
 * the success wrapping nor the error envelope. Probes and, later, partner
 * routes use it. Errors on such a route get Nest's default handling.
 */
export const RawResponse = (): MethodDecorator & ClassDecorator =>
  SetMetadata(RAW_RESPONSE, true);

/**
 * Requests whose route is marked `@RawResponse()`. The global
 * `RawResponseGuard` adds them; the success interceptor and the exception
 * filter read them, because an `ArgumentsHost` in a filter does not name the
 * handler.
 */
const rawRequests = new WeakSet<object>();

export function markRawRequest(request: object): void {
  rawRequests.add(request);
}

export function isRawRequest(request: object): boolean {
  return rawRequests.has(request);
}
