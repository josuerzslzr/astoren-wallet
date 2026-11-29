import { StandardSchemaValidationPipe } from "@nestjs/common";
import type { ValidationIssue } from "@astoren/contracts";
import { ValidationFailedError } from "./errors.types.js";

/** A Standard Schema issue; zod's issues also carry a `code`. */
interface SchemaIssue {
  readonly message: string;
  readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }>;
  readonly code?: unknown;
}

/** Maps schema issues to the `ValidationErrorBody` issues (CAP-6). */
export function toValidationIssues(
  issues: readonly SchemaIssue[],
): ValidationIssue[] {
  return issues.map((issue) => ({
    path: (issue.path ?? []).map((segment) => {
      const key = typeof segment === "object" ? segment.key : segment;
      return typeof key === "number" ? key : String(key);
    }),
    code: typeof issue.code === "string" ? issue.code : "invalid",
    message: issue.message,
  }));
}

/** The global pipe: validates every route argument declaring `schema` (AD-22). */
export function createValidationPipe(): StandardSchemaValidationPipe {
  return new StandardSchemaValidationPipe({
    exceptionFactory: (issues) =>
      new ValidationFailedError(toValidationIssues(issues)),
  });
}
