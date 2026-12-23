import {
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
  UseGuards,
  type CanActivate,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  type INestApplication,
} from "@nestjs/common";
import { ReturnCode } from "@astoren/contracts";
import request from "supertest";
import type { App } from "supertest/types.js";
import { z } from "zod";
import { ForbiddenError } from "../src/platform/errors.types.js";
import { RawResponse } from "../src/platform/raw-response.decorator.js";
import { errorOf, issuesOf } from "./support/envelopes.js";
import { createTestApp } from "./support/http-app.js";
import { captureOutput } from "./support/stdout.js";

const nestedSchema = z.object({
  order: z.object({ items: z.array(z.object({ qty: z.int().min(1) })) }),
});
const querySchema = z.object({ limit: z.coerce.number().int().max(50) });
const paramSchema = z.object({ id: z.uuid() });

/** A guard that always rejects, as an auth guard would. */
@Injectable()
class RejectingGuard implements CanActivate {
  canActivate(): boolean {
    throw new UnauthorizedException("guard said no");
  }
}

/** Test-only routes covering envelope-and-errors.md § Edge cases. */
@Controller("t")
class MatrixController {
  @Get("object")
  object() {
    return { a: 1 };
  }

  @Get("array")
  array() {
    return [];
  }

  @Get("nothing")
  nothing(): void {}

  @Post("created")
  created() {
    return { id: "x" };
  }

  @Post("nested")
  @HttpCode(200)
  nested(@Body({ schema: nestedSchema }) body: z.infer<typeof nestedSchema>) {
    return body;
  }

  @Get("query")
  query(@Query({ schema: querySchema }) q: z.infer<typeof querySchema>) {
    return q;
  }

  @Get("param/:id")
  param(@Param({ schema: paramSchema }) p: z.infer<typeof paramSchema>) {
    return p;
  }

  @Get("boom")
  boom() {
    throw new Error("db down");
  }

  @Get("forbidden-nest")
  forbiddenNest() {
    throw new ForbiddenException();
  }

  @Get("forbidden-typed")
  forbiddenTyped() {
    throw new ForbiddenError("not your wallet");
  }

  @Get("raw")
  @RawResponse()
  raw() {
    return { plain: true };
  }

  @Get("raw-boom")
  @RawResponse()
  rawBoom() {
    throw new ForbiddenException("raw route");
  }

  @Get("raw-guarded")
  @RawResponse()
  @UseGuards(RejectingGuard)
  rawGuarded() {
    return { reached: true };
  }

  @Get("conflict")
  conflict() {
    throw new ConflictException("x");
  }

  @Get("unavailable")
  unavailable() {
    throw new ServiceUnavailableException();
  }

  @Get("unauthorized")
  unauthorized() {
    throw new UnauthorizedException();
  }

  @Get("forbidden-with-cause")
  forbiddenWithCause() {
    const cause = Object.assign(new Error("upstream"), { status: 400 });
    throw new ForbiddenException("x", { cause });
  }
}

describe("envelope and exception filter", () => {
  let app: INestApplication<App>;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await createTestApp({
      extra: { controllers: [MatrixController] },
      logLevel: "error",
    });
  });

  afterAll(async () => {
    await app.close();
  });

  describe("success", () => {
    it("wraps an object, keeping GET's 200", async () => {
      await http()
        .get("/api/t/object")
        .expect(200, { returnCode: ReturnCode.Ok, body: { a: 1 } });
    });

    it("wraps an empty array as body", async () => {
      await http()
        .get("/api/t/array")
        .expect(200, { returnCode: ReturnCode.Ok, body: [] });
    });

    it("omits body when the handler returns nothing", async () => {
      const res = await http().get("/api/t/nothing").expect(200);
      expect(res.body).toStrictEqual({ returnCode: ReturnCode.Ok });
    });

    it("keeps POST's default 201", async () => {
      await http()
        .post("/api/t/created")
        .expect(201, { returnCode: ReturnCode.Ok, body: { id: "x" } });
    });

    it("leaves @RawResponse() routes unwrapped", async () => {
      await http().get("/api/t/raw").expect(200, { plain: true });
    });
  });

  describe("validation (code 100)", () => {
    it("names the nested path of a failing body field", async () => {
      const res = await http()
        .post("/api/t/nested")
        .send({ order: { items: [{ qty: 1 }, { qty: 0 }] } })
        .expect(400);
      expect(errorOf(res).returnCode).toBe(ReturnCode.ValidationFailed);
      expect(issuesOf(res)[0]).toMatchObject({
        path: ["order", "items", 1, "qty"],
        code: "too_small",
      });
    });

    it("rejects an invalid query", async () => {
      const res = await http().get("/api/t/query?limit=500").expect(400);
      expect(errorOf(res).returnCode).toBe(ReturnCode.ValidationFailed);
      expect(issuesOf(res)[0].path).toEqual(["limit"]);
    });

    it("rejects an invalid param", async () => {
      const res = await http().get("/api/t/param/not-a-uuid").expect(400);
      expect(errorOf(res).returnCode).toBe(ReturnCode.ValidationFailed);
      expect(issuesOf(res)[0]).toMatchObject({
        path: ["id"],
        code: "invalid_format",
      });
    });

    it("passes a valid query through the schema", async () => {
      await http()
        .get("/api/t/query?limit=5")
        .expect(200, { returnCode: ReturnCode.Ok, body: { limit: 5 } });
    });
  });

  describe("malformed requests (code 104)", () => {
    it("answers invalid JSON with 400 / 104", async () => {
      const res = await http()
        .post("/api/t/nested")
        .set("content-type", "application/json")
        .send("{bad")
        .expect(400);
      expect(errorOf(res)).toStrictEqual({
        returnCode: ReturnCode.MalformedRequest,
        errorMessage: "Malformed request",
      });
    });

    it("answers a body above the parser limit with 413 / 104", async () => {
      const res = await http()
        .post("/api/t/nested")
        .set("content-type", "application/json")
        .send(JSON.stringify({ pad: "x".repeat(200_000) }))
        .expect(413);
      expect(errorOf(res).returnCode).toBe(ReturnCode.MalformedRequest);
    });
  });

  describe("other errors", () => {
    it("answers an unknown route with 404 / 103", async () => {
      const res = await http().get("/api/nope").expect(404);
      expect(errorOf(res).returnCode).toBe(ReturnCode.RouteNotFound);
    });

    it("maps Nest's ForbiddenException to 403 / 102", async () => {
      const res = await http().get("/api/t/forbidden-nest").expect(403);
      expect(errorOf(res).returnCode).toBe(ReturnCode.Forbidden);
    });

    it("maps the platform ForbiddenError to 403 / 102 with its message", async () => {
      await http().get("/api/t/forbidden-typed").expect(403, {
        returnCode: ReturnCode.Forbidden,
        errorMessage: "not your wallet",
      });
    });

    it("answers an unknown error with 500 / 199, stack in the log only", async () => {
      const output = captureOutput();
      let res: request.Response;
      try {
        res = await http().get("/api/t/boom").expect(500);
      } finally {
        output.restore();
      }
      expect(res.body).toStrictEqual({
        returnCode: ReturnCode.Unexpected,
        errorMessage: "Internal server error",
      });
      expect(JSON.stringify(res.body)).not.toContain("db down");
      expect(output.text()).toContain("db down");
      expect(output.text()).toContain("MatrixController.boom");
    });

    it("maps an unmapped 4xx HttpException to 199 with its own status and message", async () => {
      await http().get("/api/t/conflict").expect(409, {
        returnCode: ReturnCode.Unexpected,
        errorMessage: "x",
      });
    });

    it("maps an unmapped 5xx HttpException to 199 with the generic message", async () => {
      const output = captureOutput();
      try {
        await http().get("/api/t/unavailable").expect(503, {
          returnCode: ReturnCode.Unexpected,
          errorMessage: "Internal server error",
        });
      } finally {
        output.restore();
      }
    });

    it("maps Nest's UnauthorizedException to 401 / 101", async () => {
      const res = await http().get("/api/t/unauthorized").expect(401);
      expect(errorOf(res).returnCode).toBe(ReturnCode.Unauthenticated);
    });

    it("keeps an exception's own code when its cause looks like a parser error", async () => {
      const res = await http().get("/api/t/forbidden-with-cause").expect(403);
      expect(errorOf(res).returnCode).toBe(ReturnCode.Forbidden);
    });

    it("gives a guard error on a @RawResponse() route Nest's default handling", async () => {
      await http().get("/api/t/raw-guarded").expect(401, {
        message: "guard said no",
        error: "Unauthorized",
        statusCode: 401,
      });
    });

    it("gives a @RawResponse() route Nest's default error handling", async () => {
      await http().get("/api/t/raw-boom").expect(403, {
        message: "raw route",
        error: "Forbidden",
        statusCode: 403,
      });
    });
  });
});
