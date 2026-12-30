import type { INestApplication } from "@nestjs/common";
import { ReturnCode } from "@astoren/contracts";
import request from "supertest";
import type { App } from "supertest/types.js";
import { errorOf, issuesOf } from "./support/envelopes.js";
import { createTestApp } from "./support/http-app.js";

describe("wallet-api (e2e)", () => {
  let app: INestApplication<App>;

  beforeEach(async () => {
    app = await createTestApp();
  });

  afterEach(async () => {
    await app.close();
  });

  it("/api/spike/echo (POST) answers the success envelope", () => {
    return request(app.getHttpServer())
      .post("/api/spike/echo")
      .send({ message: "hi" })
      .expect(200)
      .expect("traceparent", /^00-[0-9a-f]{32}-[0-9a-f]{16}-01$/)
      .expect({ returnCode: ReturnCode.Ok, body: { echoed: ["hi"] } });
  });

  it("/api/spike/echo (POST) answers the validation error envelope", async () => {
    const res = await request(app.getHttpServer())
      .post("/api/spike/echo")
      .send({ message: "", count: 11 })
      .expect(400);
    expect(errorOf(res).returnCode).toBe(ReturnCode.ValidationFailed);
    expect(issuesOf(res).map(({ path, code }) => ({ path, code }))).toEqual([
      { path: ["message"], code: "too_small" },
      { path: ["count"], code: "too_big" },
    ]);
  });
});
