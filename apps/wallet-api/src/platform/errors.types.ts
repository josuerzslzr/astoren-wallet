import { HttpStatus } from "@nestjs/common";
import {
  ReturnCode,
  type ValidationErrorBody,
  type ValidationIssue,
} from "@astoren/contracts";

/**
 * Base of every typed error (AD-21). A subclass fixes the returnCode (from
 * `@astoren/contracts`) and the HTTP status; the global exception filter turns
 * it into `{ returnCode, errorMessage, body? }`. Each module declares its own
 * subclasses; these are the `platform` ones.
 */
export abstract class AppError<TBody = unknown> extends Error {
  /**
   * @param returnCode the error kind, from `ReturnCode`
   * @param httpStatus the transport status the filter answers with
   * @param errorMessage developer and log text, never shown to users
   * @param body typed per returnCode, sent as the envelope's `body`
   */
  protected constructor(
    readonly returnCode: ReturnCode,
    readonly httpStatus: HttpStatus,
    readonly errorMessage: string,
    readonly body?: TBody,
  ) {
    super(errorMessage);
    this.name = new.target.name;
  }
}

/** A body, query or param failed its zod schema (thrown by the validation pipe). */
export class ValidationFailedError extends AppError<ValidationErrorBody> {
  constructor(issues: ValidationIssue[]) {
    super(
      ReturnCode.ValidationFailed,
      HttpStatus.BAD_REQUEST,
      "Validation failed",
      { issues },
    );
  }
}

/** The caller may not perform this action. */
export class ForbiddenError extends AppError<never> {
  constructor(errorMessage = "Forbidden") {
    super(ReturnCode.Forbidden, HttpStatus.FORBIDDEN, errorMessage);
  }
}
