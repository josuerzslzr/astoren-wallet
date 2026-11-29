import {
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from "@nestjs/common";
import { ReturnCode, type SuccessEnvelope } from "@astoren/contracts";
import { map, type Observable } from "rxjs";
import { isRawRequest } from "./raw-response.decorator.js";

/**
 * Wraps every HTTP handler result in the success envelope (CAP-3). The only
 * place that sets `returnCode` 0. `undefined` or `null` gives
 * the bodiless envelope; anything else becomes `body`. HTTP status stays Nest's.
 */
@Injectable()
export class EnvelopeInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== "http") return next.handle();
    // Raw routes were marked by the global `RawResponseGuard`.
    if (isRawRequest(context.switchToHttp().getRequest<object>())) {
      return next.handle();
    }
    return next.handle().pipe(map(envelope));
  }
}

function envelope(result: unknown): SuccessEnvelope<unknown> | SuccessEnvelope {
  return result === undefined || result === null
    ? { returnCode: ReturnCode.Ok }
    : { returnCode: ReturnCode.Ok, body: result };
}
