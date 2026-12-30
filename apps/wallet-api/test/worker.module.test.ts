import type { INestApplicationContext } from "@nestjs/common";
import { NestFactory, ModulesContainer } from "@nestjs/core";
import { WALLET_MODULES } from "../src/app.module.js";
import { DatabaseService } from "../src/platform/database/database.service.js";
import { HealthService } from "../src/platform/health.service.js";
import { ShutdownService } from "../src/platform/shutdown.service.js";
import { WorkerModule } from "../src/worker.module.js";
import { freePort, waitFor } from "./support/processes.js";

describe("worker runnable (WorkerModule)", () => {
  let ctx: INestApplicationContext | undefined;
  let base: string;

  beforeEach(async () => {
    const port = await freePort();
    process.env.HEALTH_PORT = String(port);
    base = `http://127.0.0.1:${port}`;
    ctx = await NestFactory.createApplicationContext(WorkerModule, {
      logger: false,
    });
    const database = ctx.get(DatabaseService);
    await waitFor(() => database.isInitialized, 15_000, "database connection");
  });

  afterEach(async () => {
    await ctx?.close();
  });

  it("starts an application context with all ten modules and closes cleanly", async () => {
    const registered = [...ctx!.get(ModulesContainer).values()].map(
      (m) => m.metatype,
    );
    expect(WALLET_MODULES).toHaveLength(10);
    expect(registered).toEqual(expect.arrayContaining(WALLET_MODULES));

    await ctx!.close();
    ctx = undefined;
    await expect(fetch(`${base}/healthz`)).rejects.toThrow();
  });

  it("serves /healthz and /readyz on HEALTH_PORT", async () => {
    const health = await fetch(`${base}/healthz`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: "ok" });

    const ready = await fetch(`${base}/readyz`);
    expect(ready.status).toBe(200);
    expect(await ready.json()).toEqual({
      status: "ready",
      checks: [{ name: "database", ok: true }],
    });
  });

  it("answers 503 when a readiness check fails or shutdown has begun", async () => {
    ctx!.get(HealthService).register({
      name: "failing",
      check: () => Promise.reject(new Error("down")),
      timeoutMs: 100,
    });
    const failing = await fetch(`${base}/readyz`);
    expect(failing.status).toBe(503);
    expect(await failing.json()).toEqual({
      status: "not_ready",
      checks: [
        { name: "database", ok: true },
        { name: "failing", ok: false, error: "failed" },
      ],
    });

    ctx!.get(ShutdownService).begin();
    const draining = await fetch(`${base}/readyz`);
    expect(draining.status).toBe(503);
    expect(await draining.json()).toMatchObject({ status: "not_ready" });
  });

  it("serves no other route", async () => {
    for (const path of [
      "/",
      "/api/spike/echo",
      "/api/docs-json",
      "/healthz/x",
    ]) {
      expect((await fetch(`${base}${path}`)).status, path).toBe(404);
    }
    const post = await fetch(`${base}/healthz`, { method: "POST" });
    expect(post.status).toBe(404);
  });
});
