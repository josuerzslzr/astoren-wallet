import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import type { App } from "supertest/types.js";
import { HealthService } from "../src/platform/health.service.js";
import { ShutdownService } from "../src/platform/shutdown.service.js";
import { createTestApp } from "./support/http-app.js";
import { captureOutput } from "./support/stdout.js";

const DATABASE_OK = { name: "database", ok: true };

describe("wallet-api probes", () => {
  let app: INestApplication<App>;
  const http = () => request(app.getHttpServer());

  beforeEach(async () => {
    app = await createTestApp({ logLevel: "warn" });
  });

  afterEach(async () => {
    await app.close();
  });

  it("/healthz answers 200 unwrapped", async () => {
    await http().get("/healthz").expect(200, { status: "ok" });
  });

  it("/readyz answers 200 with the database check passing", async () => {
    await http()
      .get("/readyz")
      .expect(200, { status: "ready", checks: [DATABASE_OK] });
  });

  it("probes stay unprefixed, outside /api", async () => {
    await http().get("/api/healthz").expect(404);
    await http().get("/api/readyz").expect(404);
  });

  it("/readyz answers 200 when every check passes", async () => {
    app.get(HealthService).register({
      name: "fake",
      check: () => Promise.resolve(),
      timeoutMs: 100,
    });
    await http()
      .get("/readyz")
      .expect(200, {
        status: "ready",
        checks: [DATABASE_OK, { name: "fake", ok: true }],
      });
  });

  it("/readyz keeps the failure reason out of the body and logs it at warn", async () => {
    app.get(HealthService).register({
      name: "db",
      check: () => Promise.reject(new Error("password authentication failed")),
      timeoutMs: 100,
    });
    const output = captureOutput();
    const body = await http()
      .get("/readyz")
      .expect(503)
      .then((res) => res.text)
      .finally(() => output.restore());
    expect(body).not.toContain("password authentication");
    const line = output.lines().find((l) => l.msg === "readiness check failed");
    expect(line).toMatchObject({
      level: "warn",
      check: "db",
      reason: "password authentication failed",
    });
  });

  it("/readyz answers 503 with per-check results when a check fails", async () => {
    const health = app.get(HealthService);
    health.register({
      name: "ok-check",
      check: () => Promise.resolve(),
      timeoutMs: 100,
    });
    health.register({
      name: "failing",
      check: () => Promise.reject(new Error("connection refused")),
      timeoutMs: 100,
    });
    await http()
      .get("/readyz")
      .expect(503, {
        status: "not_ready",
        checks: [
          DATABASE_OK,
          { name: "ok-check", ok: true },
          { name: "failing", ok: false, error: "failed" },
        ],
      });
  });

  it("/readyz reports a hanging check as a timeout", async () => {
    app.get(HealthService).register({
      name: "hangs",
      check: () => new Promise(() => {}),
      timeoutMs: 50,
    });
    const started = Date.now();
    await http()
      .get("/readyz")
      .expect(503, {
        status: "not_ready",
        checks: [DATABASE_OK, { name: "hangs", ok: false, error: "timeout" }],
      });
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("/readyz answers 503 not_ready once shutdown has begun, /healthz stays 200", async () => {
    app.get(ShutdownService).begin();
    const res = await http().get("/readyz").expect(503);
    expect(res.body).toMatchObject({ status: "not_ready" });
    await http().get("/healthz").expect(200, { status: "ok" });
  });

  it("/readyz answers 503 when shutdown begins while a check is pending", async () => {
    const shutdown = app.get(ShutdownService);
    app.get(HealthService).register({
      name: "slow",
      // Passes, but only after shutdown has begun.
      check: () => {
        shutdown.begin();
        return Promise.resolve();
      },
      timeoutMs: 100,
    });
    await http()
      .get("/readyz")
      .expect(503, {
        status: "not_ready",
        checks: [{ name: "shutdown", ok: false, error: "shutting down" }],
      });
  });

  it("refuses two checks with the same name", () => {
    const health = app.get(HealthService);
    const check = { name: "dup", check: () => Promise.resolve(), timeoutMs: 1 };
    health.register(check);
    expect(() => health.register(check)).toThrow(/already registered/);
  });
});
