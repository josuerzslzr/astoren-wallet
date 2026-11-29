import {
  errorEnvelopeSchema,
  validationErrorBodySchema,
  type ErrorEnvelope,
  type ValidationIssue,
} from "@astoren/contracts";

/** A response body parsed as the error envelope (fails the test otherwise). */
export function errorOf(res: { body: unknown }): ErrorEnvelope {
  return errorEnvelopeSchema.strict().parse(res.body);
}

/** The issues of a validation error envelope (fails the test otherwise). */
export function issuesOf(res: { body: unknown }): ValidationIssue[] {
  return validationErrorBodySchema.parse(errorOf(res).body).issues;
}

/** A success envelope's `body`, unvalidated. */
export function bodyOf<T>(res: { body: unknown }): T {
  return (res.body as { body: T }).body;
}
