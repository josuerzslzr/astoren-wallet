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
import type { Request } from "express";
import { AppError } from "./errors.types.js";
import { routeOf } from "./http-conventions.service.js";
import { isRawRequest } from "./raw-response.decorator.js";

const logger = new Logger("platform");

/** Sent for every non-typed error; the details go to the log only. */
const UNEXPECTED_MESSAGE = "Internal server error";

/**
 * Sent for every 104. The parser's own message can quote the raw body, so it
 * is neither sent nor logged; the status tells the kinds apart (400 invalid
 * JSON, 413 too large, …).
 */
const MALFORMED_MESSAGE = "Malformed request";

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
    const request = http.getRequest<Request>();
    if (isRawRequest(request)) {
      super.catch(exception, host);
      return;
    }
    const { status, envelope } = toEnvelope(exception);
    logRequestDetail(request, status, envelope.returnCode);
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
    logExpected(exception, exception.httpStatus, envelope);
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
    const envelope: ErrorEnvelope = {
      returnCode,
      errorMessage:
        returnCode === ReturnCode.MalformedRequest
          ? MALFORMED_MESSAGE
          : exception.message,
    };
    logExpected(exception, status, envelope);
    return { status, envelope };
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

/**
 * Logs an error the code chose to answer with (a typed `AppError` or a mapped
 * Nest exception) as the envelope that was sent. A 4xx is the client's
 * mistake: `debug`, no stack. A 5xx means we or a partner failed: `error`
 * with the stack. Envelopes never carry request values (the 104 message is
 * fixed, validation issues give path, code and a schema message), and the
 * logger masks secret keys (AD-24).
 */
function logExpected(
  exception: AppError | HttpException,
  status: number,
  envelope: ErrorEnvelope,
): void {
  const fields = { status, ...envelope };
  if (status >= 500) {
    logger.error(envelope.errorMessage, { ...fields, stack: exception.stack });
  } else {
    logger.debug("request rejected", fields);
  }
}

/**
 * At `debug`, the failed request as it arrived: route, params, query, headers
 * and parsed body (none for a body the parser rejected). The logger masks
 * secret keys and IBANs before writing (AD-24), so this line is also where
 * the masking can be checked by eye. Joined to the other lines of the request
 * by `correlationId`.
 */
function logRequestDetail(
  req: Request,
  status: number,
  returnCode: number,
): void {
  logger.debug("request detail", {
    status,
    returnCode,
    request: {
      method: req.method,
      route: routeOf(req),
      params: req.params,
      query: req.query,
      headers: req.headers,
      body: req.body as unknown,
    },
  });
}

/**
 * Logs an error nobody planned for (returnCode 199): a bug, or an exception
 * without a type. Always `error` with the stack; a thrown non-`Error` value
 * logs only its type, since the value could hold anything.
 */
function logUnexpected(exception: unknown): void {
  if (exception instanceof Error) {
    logger.error(exception.message, exception.stack);
  } else {
    logger.error("Non-error value thrown", { thrownType: typeof exception });
  }
}
