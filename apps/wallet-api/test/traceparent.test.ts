import {
  Body,
  Controller,
  HttpCode,
  Post,
  type INestApplication,
} from "@nestjs/common";
import request from "supertest";
import type { App } from "supertest/types.js";
import { z } from "zod";
import {
  currentCorrelationId,
  runWithNewTrace,
} from "../src/platform/request-context.service.js";
import {
  formatTraceparent,
  newTraceId,
  parseTraceparent,
} from "../src/platform/traceparent.js";
import { bodyOf } from "./support/envelopes.js";
import { createTestApp } from "./support/http-app.js";

interface Traced {
  correlationId: string;
}

const TRACE_ID = "0af7651916cd43dd8448eb211c80319c";
const VALID = `00-${TRACE_ID}-b7ad6b7169203331-01`;
const RESPONSE_TRACEPARENT = /^00-([0-9a-f]{32})-([0-9a-f]{16})-01$/;

describe("parseTraceparent", () => {
  it("returns the trace-id of a valid header", () => {
    expect(parseTraceparent(VALID)).toBe(TRACE_ID);
    expect(parseTraceparent(`00-${TRACE_ID}-b7ad6b7169203331-00`)).toBe(
      TRACE_ID,
    );
  });

  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["short trace-id", `00-${TRACE_ID.slice(1)}-b7ad6b7169203331-01`],
    ["long parent-id", `00-${TRACE_ID}-b7ad6b7169203331aa-01`],
    ["non-hex", `00-${"z".repeat(32)}-b7ad6b7169203331-01`],
    ["upper-case hex", `00-${TRACE_ID.toUpperCase()}-b7ad6b7169203331-01`],
    ["all-zero trace-id", `00-${"0".repeat(32)}-b7ad6b7169203331-01`],
    ["all-zero parent-id", `00-${TRACE_ID}-${"0".repeat(16)}-01`],
    ["version ff", `ff-${TRACE_ID}-b7ad6b7169203331-01`],
    ["unknown version", `01-${TRACE_ID}-b7ad6b7169203331-01`],
    ["array (repeated header)", [VALID, VALID]],
  ])("rejects %s", (_, header) => {
    expect(parseTraceparent(header)).toBeUndefined();
  });
});

describe("trace ids", () => {
  it("generates 32-hex trace-ids and a new 16-hex span-id per response", () => {
    const id = newTraceId();
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    const header = formatTraceparent(id);
    expect(RESPONSE_TRACEPARENT.exec(header)?.[1]).toBe(id);
    expect(formatTraceparent(id)).not.toBe(header);
  });

  it("runWithNewTrace opens a job scope with its own correlation id", async () => {
    expect(currentCorrelationId()).toBeUndefined();
    const ids = await Promise.all([
      runWithNewTrace(async () => {
        await new Promise((r) => setTimeout(r, 5));
        return currentCorrelationId();
      }),
      runWithNewTrace(() => Promise.resolve(currentCorrelationId())),
    ]);
    expect(ids[0]).toMatch(/^[0-9a-f]{32}$/);
    expect(ids[1]).toMatch(/^[0-9a-f]{32}$/);
    expect(ids[0]).not.toBe(ids[1]);
    expect(currentCorrelationId()).toBeUndefined();
  });
});

/** Reads the correlation id deep in the request's async scope, after the body parser. */
@Controller("trace")
class TraceController {
  @Post()
  @HttpCode(200)
  async read(@Body({ schema: z.object({ n: z.int() }) }) body: { n: number }) {
    await new Promise((r) => setTimeout(r, 5));
    return { correlationId: currentCorrelationId(), n: body.n };
  }
}

describe("traceparent middleware", () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    app = await createTestApp({ extra: { controllers: [TraceController] } });
  });

  afterAll(async () => {
    await app.close();
  });

  it("reuses a valid trace-id and answers with a new span", async () => {
    const res = await request(app.getHttpServer())
      .post("/api/trace")
      .set("traceparent", VALID)
      .send({ n: 1 })
      .expect(200);
    expect(bodyOf<Traced>(res).correlationId).toBe(TRACE_ID);
    const header = RESPONSE_TRACEPARENT.exec(res.headers.traceparent);
    expect(header?.[1]).toBe(TRACE_ID);
    expect(header?.[2]).not.toBe("b7ad6b7169203331");
  });

  it.each([
    ["no header", undefined],
    ["a malformed header", "00-abc-def-01"],
    ["an all-zero trace-id", `00-${"0".repeat(32)}-b7ad6b7169203331-01`],
    ["version ff", `ff-${TRACE_ID}-b7ad6b7169203331-01`],
  ])("generates a new trace-id for %s", async (_, header) => {
    const req = request(app.getHttpServer()).post("/api/trace");
    if (header) req.set("traceparent", header);
    const res = await req.send({ n: 2 }).expect(200);
    const id = bodyOf<Traced>(res).correlationId;
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(id).not.toBe(TRACE_ID);
    expect(RESPONSE_TRACEPARENT.exec(res.headers.traceparent)?.[1]).toBe(id);
  });

  it("gives concurrent requests separate ids", async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, n) =>
        request(app.getHttpServer()).post("/api/trace").send({ n }),
      ),
    );
    const ids = results.map((r) => bodyOf<Traced>(r).correlationId);
    expect(new Set(ids).size).toBe(5);
  });

  it("sets traceparent on error responses too", async () => {
    const res = await request(app.getHttpServer())
      .post("/api/trace")
      .set("traceparent", VALID)
      .set("content-type", "application/json")
      .send("{bad")
      .expect(400);
    expect(RESPONSE_TRACEPARENT.exec(res.headers.traceparent)?.[1]).toBe(
      TRACE_ID,
    );
  });
});
