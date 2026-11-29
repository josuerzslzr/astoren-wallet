import { applyDecorators } from "@nestjs/common";
import { ApiResponse } from "@nestjs/swagger";
import { errorEnvelopeSchema, successEnvelope } from "@astoren/contracts";
import type { z } from "zod";

export interface ApiEnvelopeOptions {
  /** Success status. Defaults to 200; pass 201 for a POST without `@HttpCode`. */
  status?: number;
  /** Statuses documented with the error envelope. Defaults to 400 and 500. */
  errors?: number[];
}

/**
 * Documents a route's responses in OpenAPI (CAP-11): the success envelope
 * around `body` (the bodiless one without it), and the error envelope
 * for each error status.
 */
export function ApiEnvelope(
  body?: z.ZodObject | z.ZodArray,
  { status = 200, errors = [400, 500] }: ApiEnvelopeOptions = {},
): MethodDecorator & ClassDecorator {
  return applyDecorators(
    ApiResponse({
      status,
      description: "Success envelope",
      standardSchema: body ? successEnvelope(body) : successEnvelope(),
    }),
    ...errors.map((errorStatus) =>
      ApiResponse({
        status: errorStatus,
        description: "Error envelope",
        standardSchema: errorEnvelopeSchema,
      }),
    ),
  );
}
