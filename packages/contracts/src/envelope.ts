import { z } from "zod";
import { ReturnCode } from "./return-codes.ts";

/**
 * Response envelopes (AD-21, amended: `body` is optional on success).
 * Success: `{ returnCode: 0, body? }`. Error: `{ returnCode, errorMessage, body? }`.
 */

/** One failed check of a request body, query or param. */
export const validationIssueSchema = z
  .object({
    path: z
      .array(z.union([z.string(), z.number()]))
      .describe("Location of the failing value inside the validated input"),
    code: z.string().describe("zod issue code, e.g. invalid_type or too_small"),
    message: z.string().describe("Developer text, never shown to users"),
  })
  .meta({ id: "ValidationIssue" });

export type ValidationIssue = z.infer<typeof validationIssueSchema>;

/** `body` of a `ReturnCode.ValidationFailed` (100) error. */
export const validationErrorBodySchema = z
  .object({ issues: z.array(validationIssueSchema) })
  .meta({ id: "ValidationErrorBody" });

export type ValidationErrorBody = z.infer<typeof validationErrorBodySchema>;

/** Every non-success response. `body` is typed per returnCode. */
export const errorEnvelopeSchema = z
  .object({
    returnCode: z
      .int()
      .min(100)
      .max(999)
      .describe("Business, validation or situation outcome (AD-21)"),
    errorMessage: z
      .string()
      .describe("Developer and log text, never shown to users"),
    body: z.unknown().optional().describe("Typed per returnCode"),
  })
  .meta({ id: "ErrorEnvelope" });

export type ErrorEnvelope = z.infer<typeof errorEnvelopeSchema>;

/** The success envelope of a handler that returns nothing. */
export const emptySuccessEnvelopeSchema = z
  .object({ returnCode: z.literal(ReturnCode.Ok) })
  .meta({ id: "SuccessEnvelope" });

/** A success envelope, with or without a body. */
export type SuccessEnvelope<T = never> = [T] extends [never]
  ? { returnCode: typeof ReturnCode.Ok }
  : { returnCode: typeof ReturnCode.Ok; body: T };

/** Any envelope the API answers with. */
export type Envelope<T = never> = SuccessEnvelope<T> | ErrorEnvelope;

/** Object or array, the only `body` shapes AD-21 allows. */
type BodySchema = z.ZodObject | z.ZodArray;

/**
 * Builds the success envelope schema around a body schema. With no body
 * schema it returns `emptySuccessEnvelopeSchema`. A body with an id `X`
 * gives the envelope the id `XEnvelope`, so the OpenAPI document gets a
 * named component; building it twice for the same body yields the same id.
 */
export function successEnvelope(): typeof emptySuccessEnvelopeSchema;
export function successEnvelope<B extends BodySchema>(
  body: B,
): z.ZodObject<{ returnCode: z.ZodLiteral<0>; body: B }>;
export function successEnvelope(body?: BodySchema) {
  if (!body) return emptySuccessEnvelopeSchema;
  const envelope = z.object({
    returnCode: z.literal(ReturnCode.Ok),
    body,
  });
  const id = body.meta()?.id;
  return typeof id === "string"
    ? envelope.meta({ id: `${id}Envelope` })
    : envelope;
}
