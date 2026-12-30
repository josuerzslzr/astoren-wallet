import type { ReturnCode } from "@astoren/contracts";
import {
  Controller,
  Get,
  HttpStatus,
  Logger,
  Param,
  type INestApplication,
} from "@nestjs/common";
import { request as httpRequest, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import request from "supertest";
import type { App } from "supertest/types.js";
import { AppError } from "../src/platform/errors.types.js";
import { JsonLogger } from "../src/platform/json-logger.service.js";
import { runWithContext } from "../src/platform/request-context.service.js";
import { createTestApp } from "./support/http-app.js";
import { captureOutput } from "./support/stdout.js";

const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** Runs `fn` against a fresh logger, returning the parsed lines and raw text. */
function logWith(
  level: ConstructorParameters<typeof JsonLogger>[0],
  fn: (logger: JsonLogger) => void,
) {
  const output = captureOutput();
  try {
    fn(new JsonLogger(level));
  } finally {
    output.restore();
  }
  return { lines: output.lines(), text: output.text() };
}

describe("JsonLogger", () => {
  it("writes one JSON object per line with level, msg, module and ISO time", () => {
    const { lines, text } = logWith("debug", (l) => {
      l.log("hello", "platform");
      l.warn("careful", "ledger");
    });
    expect(text.trim().split("\n")).toHaveLength(2);
    const { time, ...rest } = lines[0];
    expect(rest).toStrictEqual({
      level: "info",
      msg: "hello",
      module: "platform",
    });
    expect(time).toMatch(ISO_TIME);
    expect(lines[1]).toMatchObject({ level: "warn", module: "ledger" });
  });

  it("adds correlationId inside a request or job scope", () => {
    const { lines } = logWith("info", (l) =>
      runWithContext({ correlationId: "a".repeat(32) }, () =>
        l.log("in scope", "platform"),
      ),
    );
    expect(lines[0].correlationId).toBe("a".repeat(32));
  });

  it("flattens structured fields into the line", () => {
    const { lines } = logWith("info", (l) =>
      l.log("request", { method: "GET", status: 200 }, "platform"),
    );
    expect(lines[0]).toMatchObject({
      msg: "request",
      method: "GET",
      status: 200,
    });
  });

  it("keeps framework fields when a structured field collides", () => {
    const { lines } = logWith("info", (l) =>
      l.log("real", { msg: "fake", module: "fake", time: "fake" }, "platform"),
    );
    expect(lines[0]).toMatchObject({ msg: "real", module: "platform" });
    expect(lines[0].time).toMatch(ISO_TIME);
  });

  it("writes errors to stdout with their stack as a field", () => {
    const stdout: string[] = [];
    const stderr: string[] = [];
    const out = vi
      .spyOn(process.stdout, "write")
      .mockImplementation((c) => (stdout.push(String(c)), true));
    const err = vi
      .spyOn(process.stderr, "write")
      .mockImplementation((c) => (stderr.push(String(c)), true));
    try {
      const e = new Error("boom");
      new JsonLogger("error").error(e.message, e.stack, "platform");
    } finally {
      out.mockRestore();
      err.mockRestore();
    }
    expect(stderr).toEqual([]);
    const line = JSON.parse(stdout.join("")) as Record<string, unknown>;
    expect(line).toMatchObject({ level: "error", msg: "boom" });
    expect(String(line.stack)).toContain("logging.test.ts");
  });

  it.each([
    ["error", ["error"]],
    ["warn", ["error", "warn"]],
    ["info", ["error", "warn", "info"]],
    ["debug", ["error", "warn", "info", "debug", "debug"]],
  ] as const)("LOG_LEVEL=%s emits %j", (level, expected) => {
    const { lines } = logWith(level, (l) => {
      l.error("e", "m");
      l.warn("w", "m");
      l.log("i", "m");
      l.debug("d", "m");
      l.verbose("v", "m");
    });
    expect(lines.map((line) => line.level)).toEqual(expected);
  });

  it("masks secret keys at any depth, case-insensitively, payout* included", () => {
    const { lines, text } = logWith("info", (l) =>
      l.log(
        "masked",
        {
          Authorization: "Bearer s3cr3t-1",
          nested: {
            password: "s3cr3t-2",
            list: [{ apiKey: "s3cr3t-3" }, { SIGNATURE: "s3cr3t-4" }],
            "set-cookie": "s3cr3t-5",
          },
          token: "s3cr3t-6",
          secret: "s3cr3t-7",
          withdrawalCode: "s3cr3t-8",
          payoutIban: "s3cr3t-9",
          payout: { account: "s3cr3t-10" },
          cookie: "s3cr3t-11",
          kept: "visible",
        },
        "platform",
      ),
    );
    expect(text).not.toContain("s3cr3t");
    expect(lines[0]).toMatchObject({
      Authorization: "[REDACTED]",
      payoutIban: "[REDACTED]",
      payout: "[REDACTED]",
      kept: "visible",
    });
  });

  it("masks secret words and secret code keys, keeps diagnostic codes", () => {
    const { lines, text } = logWith("info", (l) =>
      l.log(
        "compound",
        {
          accessToken: "s3cr3t-a",
          clientSecret: "s3cr3t-b",
          "x-signature": "s3cr3t-c",
          withdrawalCode: "s3cr3t-d",
          otpCode: "s3cr3t-e",
          refresh_token: "s3cr3t-f",
          verificationCode: "s3cr3t-g",
          OTP: "s3cr3t-h",
          totp: "s3cr3t-i",
          code: "ECONNREFUSED",
          codeLength: 6,
          returnCode: 100,
          statusCode: 503,
          sqlStateCode: "40001",
        },
        "platform",
      ),
    );
    expect(text).not.toContain("s3cr3t");
    expect(lines[0]).toMatchObject({
      code: "ECONNREFUSED",
      codeLength: 6,
      returnCode: 100,
      statusCode: 503,
      sqlStateCode: "40001",
    });
  });

  it("matches secret keys across separators and payout names", () => {
    const { lines, text } = logWith("info", (l) =>
      l.log(
        "keys",
        {
          "x-api-key": "s3cr3t-k1",
          account_number: "s3cr3t-k2",
          accountHolder: "s3cr3t-k3",
          IBAN: "s3cr3t-k4",
          "withdrawal-code": "s3cr3t-k5",
          accountId: "acc-1",
        },
        "platform",
      ),
    );
    expect(text).not.toContain("s3cr3t");
    expect(lines[0]).toMatchObject({ accountId: "acc-1" });
  });

  it("masks IBANs under any key and inside text, keeping look-alikes", () => {
    const { lines, text } = logWith("info", (l) =>
      l.log(
        "ibans",
        {
          destination: "DE89 3704 0044 0532 0130 00",
          note: "send it to gb82west12345698765432 please",
          wrongChecksum: "DE00370400440532013000",
          hexId: "ab12cdef0123456789abcdef01234567",
        },
        "platform",
      ),
    );
    expect(text).not.toContain("3704 0044");
    expect(text).not.toContain("gb82west");
    expect(lines[0]).toMatchObject({
      destination: "[REDACTED]",
      note: "send it to [REDACTED] please",
      wrongChecksum: "DE00370400440532013000",
      hexId: "ab12cdef0123456789abcdef01234567",
    });
  });

  it("masks inside class instances, Maps, Sets and errors", () => {
    class Ent {
      id = "ent-1";
      payoutIban = "s3cr3t-1";
      accessToken = "s3cr3t-2";
    }
    const err = Object.assign(new Error("upstream failed"), {
      code: "ECONNRESET",
      apiKey: "s3cr3t-3",
      cause: { password: "s3cr3t-4" },
    });
    const { lines, text } = logWith("info", (l) =>
      l.log(
        "containers",
        {
          e: new Ent(),
          m: new Map<string, unknown>([
            ["token", "s3cr3t-5"],
            ["nested", { secret: "s3cr3t-6" }],
          ]),
          s: new Set([{ signature: "s3cr3t-7" }]),
          err,
        },
        "platform",
      ),
    );
    expect(text).not.toContain("s3cr3t");
    expect(text).toContain("ent-1");
    expect(text).toContain("ECONNRESET");
    expect(text).toContain("upstream failed");
    expect(lines[0]).toMatchObject({ e: { id: "ent-1" } });
  });

  it("keeps an error's own code readable", () => {
    const err = Object.assign(new Error("refused"), { code: "ECONNREFUSED" });
    const { text } = logWith("info", (l) =>
      l.error(err, undefined, "platform"),
    );
    expect(text).toContain("ECONNREFUSED");
  });

  it("masks an object referenced twice in both places", () => {
    const shared = { payoutRef: "ref-1" };
    const { text } = logWith("info", (l) =>
      l.log("twice", { a: shared, b: [shared] }, "platform"),
    );
    expect(text).not.toContain("ref-1");
  });
});

@Controller("t")
class ParamController {
  @Get("param/:id")
  param(@Param("id") id: string) {
    return { length: id.length };
  }
}

describe("request logging", () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const startup = captureOutput();
    try {
      app = await createTestApp({
        logLevel: "info",
        extra: { controllers: [ParamController] },
      });
    } finally {
      startup.restore();
    }
  });

  afterAll(async () => {
    await app.close();
  });

  /**
   * Sends `fn`'s requests with output captured, waiting until `accessLines`
   * access lines have been written (on each response's `close` event).
   */
  async function capture(fn: () => Promise<unknown>, accessLines = 0) {
    const output = captureOutput();
    try {
      await fn();
      await vi.waitFor(() => {
        const written = output.lines().filter((l) => l.msg === "request");
        if (written.length < accessLines) throw new Error("not yet");
      });
    } finally {
      output.restore();
    }
    return output;
  }

  it("writes one access line per request with method, route, status and duration", async () => {
    const output = await capture(async () => {
      await request(app.getHttpServer())
        .post("/api/spike/echo?debug=leak-q")
        .send({ message: "hi" })
        .expect(200);
      await request(app.getHttpServer())
        .get("/api/missing?x=leak-q2")
        .expect(404);
    }, 2);
    const access = output.lines().filter((l) => l.msg === "request");
    expect(access).toHaveLength(2);
    expect(access[0]).toMatchObject({
      level: "info",
      module: "platform",
      method: "POST",
      route: "/api/spike/echo",
      status: 200,
    });
    expect(access[0].correlationId).toMatch(/^[0-9a-f]{32}$/);
    expect(typeof access[0].durationMs).toBe("number");
    expect(access[1]).toMatchObject({ route: "/api/missing", status: 404 });
    expect(output.text()).not.toContain("leak-q");
  });

  it("never logs a bearer token, a secret header or a password", async () => {
    const token = "tkn-9f1c2e7a";
    const signature = "sig-77d0b3aa";
    const password = "pwd-c4a19e05";
    const output = await capture(async () => {
      for (const body of [
        { message: "ok", password },
        { message: "", password }, // fails validation
        { message: 42, password }, // fails validation, wrong type
      ]) {
        await request(app.getHttpServer())
          .post("/api/spike/echo")
          .set("authorization", `Bearer ${token}`)
          .set("x-signature", signature)
          .send(body);
      }
      await request(app.getHttpServer())
        .post("/api/spike/echo")
        .set("authorization", `Bearer ${token}`)
        .set("content-type", "application/json")
        .send(`{"password":"${password}",`); // malformed JSON
    }, 4);
    const text = output.text();
    expect(output.lines().filter((l) => l.msg === "request")).toHaveLength(4);
    // Rejection reasons and request details are debug-only.
    expect(
      output
        .lines()
        .some(
          (l) => l.msg === "request rejected" || l.msg === "request detail",
        ),
    ).toBe(false);
    expect(text).not.toContain(token);
    expect(text).not.toContain(signature);
    expect(text).not.toContain(password);
  });

  it("logs the route pattern of a parameterised route, never its values", async () => {
    const id = "6f1f8a3c-2b4d-4e5f-9a7b-1c2d3e4f5a6b";
    const output = await capture(async () => {
      await request(app.getHttpServer()).get(`/api/t/param/${id}`).expect(200);
    }, 1);
    const access = output.lines().filter((l) => l.msg === "request");
    expect(access[0]).toMatchObject({ route: "/api/t/param/:id", status: 200 });
    expect(output.text()).not.toContain(id);
  });

  it("logs an aborted request as aborted, without a status", async () => {
    const server = app.getHttpServer() as Server;
    if (!server.listening)
      await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address() as AddressInfo;
    const output = await capture(async () => {
      const req = httpRequest({
        host: "127.0.0.1",
        port,
        method: "POST",
        path: "/api/spike/echo",
        headers: { "content-type": "application/json", "content-length": 100 },
      });
      req.on("error", () => {});
      req.flushHeaders();
      req.write('{"message":');
      await new Promise((r) => setTimeout(r, 100));
      req.destroy();
    }, 1);
    const access = output.lines().filter((l) => l.msg === "request");
    expect(access[0]).toMatchObject({
      route: "/api/spike/echo",
      aborted: true,
    });
    expect(access[0]).not.toHaveProperty("status");
  });

  it("uses the Nest logger context as module", async () => {
    const output = await capture(() => {
      new Logger("ledger").log("from a module");
      return Promise.resolve();
    });
    expect(output.lines()[0]).toMatchObject({
      msg: "from a module",
      module: "ledger",
    });
  });
});

/** A typed 5xx error, as a partner-facing module might declare one. */
class PartnerDownError extends AppError<never> {
  constructor() {
    // No 5xx returnCode exists yet in contracts; 399 stands in for one.
    super(399 as ReturnCode, HttpStatus.BAD_GATEWAY, "Partner did not answer");
  }
}

@Controller("t")
class FailingController {
  @Get("partner")
  partner(): never {
    throw new PartnerDownError();
  }
}

describe("expected errors in the log", () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const startup = captureOutput();
    try {
      app = await createTestApp({
        logLevel: "debug",
        extra: { controllers: [FailingController] },
      });
    } finally {
      startup.restore();
    }
  });

  afterAll(async () => {
    await app.close();
  });

  /** The `request rejected` lines written while `fn`'s requests run. */
  async function rejectedLines(fn: () => Promise<unknown>) {
    const output = captureOutput();
    try {
      await fn();
    } finally {
      output.restore();
    }
    return {
      text: output.text(),
      rejected: output.lines().filter((l) => l.msg === "request rejected"),
    };
  }

  it("logs a malformed body with the fixed message, never the body", async () => {
    const password = "pwd-5be2d0f1";
    const { text, rejected } = await rejectedLines(() =>
      request(app.getHttpServer())
        .post("/api/spike/echo")
        .set("content-type", "application/json")
        .send(`{"secret-ish":"${password}",`)
        .expect(400),
    );
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toMatchObject({
      level: "debug",
      module: "platform",
      returnCode: 104,
      status: 400,
      errorMessage: "Malformed request",
    });
    expect(rejected[0].correlationId).toMatch(/^[0-9a-f]{32}$/);
    expect(text).not.toContain(password);
  });

  it("logs validation issues from the envelope body, without values", async () => {
    const value = "val-91c3e2ab";
    const { text, rejected } = await rejectedLines(() =>
      request(app.getHttpServer())
        .post("/api/spike/echo")
        .send({ message: value, count: 0 })
        .expect(400),
    );
    expect(rejected).toHaveLength(1);
    expect(rejected[0]).toMatchObject({
      returnCode: 100,
      status: 400,
      errorMessage: "Validation failed",
      body: { issues: [{ path: ["count"], code: "too_small" }] },
    });
    // Neither the envelope nor the request detail line carries values.
    expect(text).not.toContain(value);
  });

  it("logs other 4xx rejections with their returnCode and status", async () => {
    const { rejected } = await rejectedLines(() =>
      request(app.getHttpServer()).get("/api/missing").expect(404),
    );
    expect(rejected).toEqual([
      expect.objectContaining({
        returnCode: 103,
        status: 404,
        errorMessage: "Cannot GET /api/missing",
      }),
    ]);
  });

  it("logs a 5xx typed error at error with its stack", async () => {
    const output = captureOutput();
    try {
      await request(app.getHttpServer()).get("/api/t/partner").expect(502);
    } finally {
      output.restore();
    }
    const failed = output.lines().filter((l) => l.level === "error");
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({
      msg: "Partner did not answer",
      module: "platform",
      returnCode: 399,
      status: 502,
      errorMessage: "Partner did not answer",
    });
    expect(String(failed[0].stack)).toContain("PartnerDownError");
    expect(output.lines().some((l) => l.msg === "request rejected")).toBe(
      false,
    );
  });

  it("logs the failed request's shape at debug, never its values", async () => {
    const token = "tkn-0d9e4b21";
    const signature = "sig-3a7f10c8";
    const apiKey = "key-6c2e9d03";
    const password = "pwd-a1b2c3d4";
    const iban = "DE89 3704 0044 0532 0130 00";
    // Under keys the redaction rule does not know: only the shape protects them.
    const note = "note-free-text-7e";
    const code = "WD-4821-9930";
    const output = captureOutput();
    try {
      await request(app.getHttpServer())
        .post("/api/spike/echo?page=2&token=qtk-55e1")
        .set("authorization", `Bearer ${token}`)
        .set("x-signature", signature)
        .set("x-api-key", apiKey)
        .set("cookie", "session=ck-77aa")
        .send({
          message: "",
          password,
          destination: iban,
          extra: { note, code, tags: ["a", "bb"], n: 1, ok: true, x: null },
        })
        .expect(400);
    } finally {
      output.restore();
    }
    const detail = output.lines().filter((l) => l.msg === "request detail");
    expect(detail).toHaveLength(1);
    expect(detail[0]).toMatchObject({
      level: "debug",
      status: 400,
      returnCode: 100,
      request: {
        method: "POST",
        route: "/api/spike/echo",
        params: {},
        query: { page: "string(1)", token: "[REDACTED]" },
        headers: {
          "content-type": "application/json",
          authorization: "[REDACTED]",
          "x-signature": "[REDACTED]",
          "x-api-key": "[REDACTED]",
          cookie: "[REDACTED]",
        },
        body: {
          message: "string(0)",
          password: "[REDACTED]",
          destination: "string(27)",
          extra: {
            note: "string(17)",
            code: "string(12)",
            tags: ["string(1)", "string(2)"],
            n: "number",
            ok: "boolean",
            x: "null",
          },
        },
      },
    });
    const text = output.text();
    for (const secret of [token, signature, apiKey, password, note, code]) {
      expect(text).not.toContain(secret);
    }
    for (const fragment of ["3704 0044", "qtk-55e1", "ck-77aa"]) {
      expect(text).not.toContain(fragment);
    }
  });

  it("names headers outside the allow-list without their values", async () => {
    const output = captureOutput();
    try {
      await request(app.getHttpServer())
        .get("/api/missing")
        .set("x-partner-ref", "ref-31f0a9")
        .set(
          "traceparent",
          "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
        )
        .expect(404);
    } finally {
      output.restore();
    }
    const detail = output.lines().find((l) => l.msg === "request detail");
    expect(detail).toMatchObject({
      request: {
        headers: {
          "x-partner-ref": "[present]",
          traceparent:
            "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
        },
      },
    });
    expect(output.text()).not.toContain("ref-31f0a9");
  });

  it("logs the request of a 5xx and of a malformed body too", async () => {
    const output = captureOutput();
    try {
      await request(app.getHttpServer()).get("/api/t/partner").expect(502);
      await request(app.getHttpServer())
        .post("/api/spike/echo")
        .set("content-type", "application/json")
        .send("{bad")
        .expect(400);
    } finally {
      output.restore();
    }
    const detail = output.lines().filter((l) => l.msg === "request detail");
    expect(detail).toHaveLength(2);
    expect(detail[0]).toMatchObject({
      status: 502,
      request: { route: "/api/t/partner" },
    });
    expect(detail[1]).toMatchObject({
      status: 400,
      returnCode: 104,
      request: { route: "/api/spike/echo" },
    });
    expect(detail[1].request).not.toHaveProperty("body");
    expect(output.text()).not.toContain("{bad");
  });
});
