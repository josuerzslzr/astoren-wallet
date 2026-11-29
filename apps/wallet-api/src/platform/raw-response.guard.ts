import {
  Injectable,
  type CanActivate,
  type ExecutionContext,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import { markRawRequest, RAW_RESPONSE } from "./raw-response.decorator.js";

/**
 * Marks requests to `@RawResponse()` routes before anything else can throw.
 * Global guards run first in Nest's pipeline (before other guards,
 * interceptors and pipes), so an error from a later guard on a raw route
 * still gets Nest's default handling. Never blocks a request.
 */
@Injectable()
export class RawResponseGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    if (context.getType() !== "http") return true;
    const raw = this.reflector.getAllAndOverride<boolean | undefined>(
      RAW_RESPONSE,
      [context.getHandler(), context.getClass()],
    );
    if (raw) markRawRequest(context.switchToHttp().getRequest<object>());
    return true;
  }
}
