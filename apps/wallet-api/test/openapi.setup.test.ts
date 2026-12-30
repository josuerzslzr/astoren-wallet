import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import { ReturnCode } from "@astoren/contracts";
import request from "supertest";
import type { App } from "supertest/types.js";
import { AppModule } from "../src/app.module.js";
import { setupOpenApi } from "../src/openapi.setup.js";
import { applyHttpConventions } from "../src/platform/http-conventions.service.js";
import { errorOf } from "./support/envelopes.js";

/** The parts of the served OpenAPI JSON this test reads. */
interface OpenApiJson {
  paths: Record<
    string,
    {
      post: {
        requestBody: { content: Record<string, { schema: unknown }> };
        responses: Record<
          string,
          { content?: Record<string, { schema: unknown }> }
        >;
      };
    }
  >;
  components: {
    schemas: Record<
      string,
      {
        type?: string;
        required?: string[];
        properties: Record<string, unknown>;
      }
    >;
  };
}

describe("OpenAPI spike (POST /spike/echo)", () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    applyHttpConventions(app);
    setupOpenApi(app);
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  it("serves the zod-derived request schema in /api/docs-json", async () => {
    const res = await request(app.getHttpServer())
      .get("/api/docs-json")
      .expect(200);
    const doc = res.body as OpenApiJson;

    const body =
      doc.paths["/api/spike/echo"].post.requestBody.content["application/json"]
        .schema;
    expect(body).toEqual({ $ref: "#/components/schemas/SpikeEchoRequest" });

    const schema = doc.components.schemas.SpikeEchoRequest;
    expect(schema.type).toBe("object");
    expect(schema.required).toEqual(["message"]);
    expect(schema.properties.message).toMatchObject({
      type: "string",
      minLength: 1,
      maxLength: 200,
    });
    expect(schema.properties.count).toMatchObject({
      type: "integer",
      minimum: 1,
      maximum: 10,
      default: 1,
    });
  });

  it("documents the success envelope around the body and the error envelope", async () => {
    const res = await request(app.getHttpServer())
      .get("/api/docs-json")
      .expect(200);
    const doc = res.body as OpenApiJson;
    const responses = doc.paths["/api/spike/echo"].post.responses;
    const schemaOf = (status: string) =>
      responses[status]?.content?.["application/json"]?.schema;

    expect(schemaOf("200")).toEqual({
      $ref: "#/components/schemas/SpikeEchoResponseEnvelope",
    });
    const envelope = doc.components.schemas.SpikeEchoResponseEnvelope;
    expect(envelope.required).toEqual(["returnCode", "body"]);
    expect(envelope.properties.returnCode).toMatchObject({
      enum: [ReturnCode.Ok],
    });
    expect(envelope.properties.body).toEqual({
      $ref: "#/components/schemas/SpikeEchoResponse",
    });
    expect(doc.components.schemas.SpikeEchoResponse.required).toEqual([
      "echoed",
    ]);

    for (const status of ["400", "500"]) {
      expect(schemaOf(status), status).toEqual({
        $ref: "#/components/schemas/ErrorEnvelope",
      });
    }
    expect(doc.components.schemas.ErrorEnvelope.required).toEqual([
      "returnCode",
      "errorMessage",
    ]);
  });

  it("leaves the probes out of the document", async () => {
    const res = await request(app.getHttpServer())
      .get("/api/docs-json")
      .expect(200);
    const paths = Object.keys((res.body as OpenApiJson).paths);
    expect(paths).not.toContain("/healthz");
    expect(paths).not.toContain("/readyz");
  });

  it("validates the body through the Standard Schema route option", async () => {
    await request(app.getHttpServer())
      .post("/api/spike/echo")
      .send({ message: "hi", count: 2 })
      .expect(200, {
        returnCode: ReturnCode.Ok,
        body: { echoed: ["hi", "hi"] },
      });

    const res = await request(app.getHttpServer())
      .post("/api/spike/echo")
      .send({ message: "" })
      .expect(400);
    expect(errorOf(res).returnCode).toBe(ReturnCode.ValidationFailed);
  });

  it("applies the zod default when count is omitted", async () => {
    await request(app.getHttpServer())
      .post("/api/spike/echo")
      .send({ message: "hi" })
      .expect(200, { returnCode: ReturnCode.Ok, body: { echoed: ["hi"] } });
  });

  it("serves /api/docs-json unwrapped", async () => {
    const res = await request(app.getHttpServer())
      .get("/api/docs-json")
      .expect(200);
    expect(res.body).toHaveProperty("openapi");
    expect(res.body).not.toHaveProperty("returnCode");
  });
});
