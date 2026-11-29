import {
  Catch,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Logger,
  NotFoundException,
  UnauthorizedException,
  type ArgumentsHost,
} from "@nestjs/common";
import { BaseExceptionFilter } from "@nestjs/core";
import { ReturnCode, type ErrorEnvelope } from "@astoren/contracts";
import { AppError } from "./errors.types.js";
import { isRawRequest } from "./raw-response.decorator.js";

const logger = new Logger("platform");

/** Sent for every non-typed error; the details go to the log only. */
const UNEXPECTED_MESSAGE = "Internal server error";

/**
 * The single exception filter (CAP-4): builds every error envelope. Typed
 * errors carry their own fields, Nest HTTP exceptions are mapped per
 * envelope-and-errors.md, and anything else is 500 / 199 with its stack
 * logged. Routes marked `@RawResponse()` get Nest's default handling.
 */
@Catch()
export class EnvelopeExceptionFilter extends BaseExceptionFilter {
  override catch(exception: unknown, host: ArgumentsHost): void {
    if (host.getType() !== "http") throw exception;
    const http = host.switchToHttp();
    if (isRawRequest(http.getRequest<object>())) {
      super.catch(exception, host);
      return;
    }
    const { status, envelope } = toEnvelope(exception);
    const adapter = this.httpAdapterHost!.httpAdapter;
    const response = http.getResponse<unknown>();
    if (adapter.isHeadersSent(response)) {
      adapter.end(response);
      return;
    }
    adapter.reply(response, envelope, status);
  }
}

/** The HTTP status and envelope for any thrown value. */
export function toEnvelope(exception: unknown): {
  status: number;
  envelope: ErrorEnvelope;
} {
  if (exception instanceof AppError) {
    const envelope: ErrorEnvelope = {
      returnCode: exception.returnCode,
      errorMessage: exception.errorMessage,
    };
    if (exception.body !== undefined) envelope.body = exception.body;
    return { status: exception.httpStatus, envelope };
  }
  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const returnCode = returnCodeOf(exception);
    if (returnCode === ReturnCode.Unexpected) {
      logUnexpected(exception);
      return {
        status,
        envelope: {
          returnCode,
          errorMessage: status >= 500 ? UNEXPECTED_MESSAGE : exception.message,
        },
      };
    }
    return {
      status,
      envelope: { returnCode, errorMessage: exception.message },
    };
  }
  logUnexpected(exception);
  return {
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    envelope: {
      returnCode: ReturnCode.Unexpected,
      errorMessage: UNEXPECTED_MESSAGE,
    },
  };
}

function returnCodeOf(exception: HttpException): ReturnCode {
  // Instance types first: a NotFound/Forbidden/Unauthorized thrown with a
  // 4xx Error as `cause` keeps its own code.
  if (exception instanceof NotFoundException) return ReturnCode.RouteNotFound;
  if (exception instanceof ForbiddenException) return ReturnCode.Forbidden;
  if (exception instanceof UnauthorizedException) {
    return ReturnCode.Unauthenticated;
  }
  // The Express adapter maps body-parser failures (invalid JSON, body too
  // large, …) to an HttpException whose `cause` is the parser's error.
  if (isParserError(exception.cause)) return ReturnCode.MalformedRequest;
  return ReturnCode.Unexpected;
}

/** body-parser's `SyntaxError` / http-errors (`status` below 500), or Express's `URIError`. */
function isParserError(cause: unknown): boolean {
  if (!(cause instanceof Error)) return false;
  const { status, statusCode } = cause as {
    status?: unknown;
    statusCode?: unknown;
  };
  const code = typeof status === "number" ? status : statusCode;
  return typeof code === "number" && code >= 400 && code < 500;
}

function logUnexpected(exception: unknown): void {
  if (exception instanceof Error) {
    logger.error(exception.message, exception.stack);
  } else {
    logger.error("Non-error value thrown", { thrownType: typeof exception });
  }
}
