import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  emptySuccessEnvelopeSchema,
  errorEnvelopeSchema,
  successEnvelope,
  validationErrorBodySchema,
} from "../src/envelope.ts";
import { RETURN_CODE_RANGES, ReturnCode } from "../src/return-codes.ts";
import { spikeEchoResponseSchema } from "../src/spike.schema.ts";

describe("ReturnCode", () => {
  test("holds 0 and the Story 1.2 platform codes", () => {
    expect(ReturnCode).toEqual({
      Ok: 0,
      ValidationFailed: 100,
      Unauthenticated: 101,
      Forbidden: 102,
      RouteNotFound: 103,
      MalformedRequest: 104,
      Unexpected: 199,
    });
  });

  test("codes are unique", () => {
    const codes = Object.values(ReturnCode);
    expect(new Set(codes).size).toBe(codes.length);
  });

  test("every non-zero code lies in the platform range", () => {
    const { min, max } = RETURN_CODE_RANGES.platform;
    for (const code of Object.values(ReturnCode).filter((c) => c !== 0)) {
      expect(code).toBeGreaterThanOrEqual(min);
      expect(code).toBeLessThanOrEqual(max);
    }
  });

  test("module ranges are three-digit hundreds blocks, success is 0", () => {
    expect(RETURN_CODE_RANGES.success).toEqual({ min: 0, max: 0 });
    for (const [name, range] of Object.entries(RETURN_CODE_RANGES)) {
      if (name === "success") continue;
      expect(range.min % 100, name).toBe(0);
      expect(range.max, name).toBe(range.min + 99);
    }
  });
});

describe("success envelope", () => {
  const envelope = successEnvelope(spikeEchoResponseSchema);

  test("accepts returnCode 0 with an object body", () => {
    expect(envelope.parse({ returnCode: 0, body: { echoed: ["a"] } })).toEqual({
      returnCode: 0,
      body: { echoed: ["a"] },
    });
  });

  test("accepts an array body", () => {
    const list = successEnvelope(z.array(z.string()));
    expect(list.parse({ returnCode: 0, body: [] })).toEqual({
      returnCode: 0,
      body: [],
    });
  });

  test("rejects a non-zero returnCode and a body that fails its schema", () => {
    expect(
      envelope.safeParse({ returnCode: 100, body: { echoed: [] } }).success,
    ).toBe(false);
    expect(
      envelope.safeParse({ returnCode: 0, body: { echoed: [1] } }).success,
    ).toBe(false);
  });

  test("without a body schema it is the bodiless envelope", () => {
    expect(successEnvelope()).toBe(emptySuccessEnvelopeSchema);
    expect(emptySuccessEnvelopeSchema.parse({ returnCode: 0 })).toEqual({
      returnCode: 0,
    });
  });

  test("names the envelope after the body's id", () => {
    expect(envelope.meta()?.id).toBe("SpikeEchoResponseEnvelope");
    expect(successEnvelope(z.object({})).meta()?.id).toBeUndefined();
  });
});

describe("error envelope", () => {
  test("accepts returnCode, errorMessage and an optional body", () => {
    expect(
      errorEnvelopeSchema.parse({ returnCode: 199, errorMessage: "boom" }),
    ).toEqual({ returnCode: 199, errorMessage: "boom" });
    expect(
      errorEnvelopeSchema.parse({
        returnCode: 100,
        errorMessage: "Validation failed",
        body: { issues: [] },
      }).body,
    ).toEqual({ issues: [] });
  });

  test("rejects success and non-three-digit codes, and a missing message", () => {
    for (const returnCode of [0, 99, 1000, 100.5]) {
      expect(
        errorEnvelopeSchema.safeParse({ returnCode, errorMessage: "x" })
          .success,
        String(returnCode),
      ).toBe(false);
    }
    expect(errorEnvelopeSchema.safeParse({ returnCode: 100 }).success).toBe(
      false,
    );
  });
});

describe("validation error body", () => {
  test("accepts issues with mixed string and number paths", () => {
    const body = {
      issues: [
        {
          path: ["items", 0, "amount"],
          code: "too_small",
          message: "Too small",
        },
      ],
    };
    expect(validationErrorBodySchema.parse(body)).toEqual(body);
  });

  test("rejects an issue without a code", () => {
    expect(
      validationErrorBodySchema.safeParse({
        issues: [{ path: [], message: "x" }],
      }).success,
    ).toBe(false);
  });
});
