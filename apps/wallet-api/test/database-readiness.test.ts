// CAP-6: readiness follows the database connection. A TCP proxy in front of
// the test container takes "the database" away and brings it back.
import type { INestApplication, INestApplicationContext } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import request from "supertest";
import type { App } from "supertest/types.js";
import { DataSource } from "typeorm";
import { parseApiConfig } from "../src/platform/config.service.js";
import {
  CONNECTION_TIMEOUT_MS,
  QUERY_TIMEOUT_MS,
  createDataSourceOptions,
} from "../src/platform/database/data-source.service.js";
import { RETRY_FIRST_DELAY_MS } from "../src/platform/database/database.service.js";
import { WorkerModule } from "../src/worker.module.js";
import { startDbProxy, type DbProxy } from "./support/database.js";
import { createTestApp } from "./support/http-app.js";
import { freePort } from "./support/processes.js";

const NOT_READY = {
  status: "not_ready",
  checks: [{ name: "database", ok: false, error: "failed" }],
};
const READY = { status: "ready", checks: [{ name: "database", ok: true }] };

/** Driver wording that must never reach the unauthenticated `/readyz` body. */
const DRIVER_TEXT = /ECONN|terminated|timeout|connect|password|postgres/i;

let proxy: DbProxy;
let saved: { host?: string; port?: string };

beforeEach(async () => {
  proxy = await startDbProxy("down");
  saved = { host: process.env.DB_HOST, port: process.env.DB_PORT };
  process.env.DB_HOST = proxy.host;
  process.env.DB_PORT = String(proxy.port);
});

afterEach(async () => {
  process.env.DB_HOST = saved.host;
  process.env.DB_PORT = saved.port;
  await proxy.close();
});

describe("wallet-api readiness and the database", () => {
  let app: INestApplication<App>;
  const readyz = () => request(app.getHttpServer()).get("/readyz");

  afterEach(async () => {
    await app?.close();
  });

  it("boots with the database down: /healthz 200, /readyz 503 naming database", async () => {
    app = await createTestApp({ waitForDatabase: false });
    await request(app.getHttpServer()).get("/healthz").expect(200);
    const res = await readyz().expect(503);
    expect(res.body).toEqual(NOT_READY);
    expect(res.text).not.toMatch(DRIVER_TEXT);
  });

  it("turns ready once the database answers, then follows it down and up", async () => {
    app = await createTestApp({ waitForDatabase: false });
    await readyz().expect(503);

    proxy.up();
    await vi.waitFor(() => readyz().expect(200, READY), {
      timeout: 15_000,
      interval: 100,
    });

    proxy.down();
    const down = await readyz().expect(503);
    expect(down.body).toEqual(NOT_READY);
    expect(down.text).not.toMatch(DRIVER_TEXT);
    await request(app.getHttpServer()).get("/healthz").expect(200);

    proxy.up();
    await vi.waitFor(() => readyz().expect(200, READY), {
      timeout: 15_000,
      interval: 100,
    });
  }, 30_000);
});

describe("worker readiness and the database", () => {
  let ctx: INestApplicationContext | undefined;

  afterEach(async () => {
    await ctx?.close();
    ctx = undefined;
  });

  it("boots with the database down and follows it", async () => {
    const port = await freePort();
    process.env.HEALTH_PORT = String(port);
    ctx = await NestFactory.createApplicationContext(WorkerModule, {
      logger: false,
    });
    const base = `http://127.0.0.1:${port}`;

    expect((await fetch(`${base}/healthz`)).status).toBe(200);
    const down = await fetch(`${base}/readyz`);
    expect(down.status).toBe(503);
    expect(await down.json()).toEqual(NOT_READY);

    proxy.up();
    await vi.waitFor(
      async () => {
        const res = await fetch(`${base}/readyz`);
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual(READY);
      },
      { timeout: 15_000, interval: 100 },
    );

    proxy.down();
    expect((await fetch(`${base}/readyz`)).status).toBe(503);
    expect((await fetch(`${base}/healthz`)).status).toBe(200);
  }, 30_000);
});

describe("DataSource.initialize() after a failure (SPEC § Assumptions)", () => {
  it("can be called again and then connects", async () => {
    const dataSource = new DataSource(
      createDataSourceOptions(parseApiConfig(process.env), { as: "app" }),
    );
    await expect(dataSource.initialize()).rejects.toThrow();
    expect(dataSource.isInitialized).toBe(false);

    proxy.up();
    await dataSource.initialize();
    try {
      expect(await dataSource.query("SELECT 1 AS one")).toEqual([{ one: 1 }]);
    } finally {
      await dataSource.destroy();
    }
  });
});

describe("a connect attempt that never gets an answer", () => {
  it("times out and the retry loop tries again", async () => {
    proxy.stall();
    const app = await createTestApp({ waitForDatabase: false });
    try {
      await vi.waitFor(() => expect(proxy.accepted).toBeGreaterThan(1), {
        timeout: CONNECTION_TIMEOUT_MS + RETRY_FIRST_DELAY_MS + 3_000,
        interval: 100,
      });
    } finally {
      proxy.down();
      await app.close();
    }
  }, 20_000);
});

describe("a connection that goes silent after authentication", () => {
  let app: INestApplication<App>;
  const readyz = () => request(app.getHttpServer()).get("/readyz");

  afterEach(async () => {
    proxy.down();
    await app?.close();
  });

  it("bounds initialize(): the retry loop connects once the database answers", async () => {
    proxy.stallAfterAuth();
    app = await createTestApp({ waitForDatabase: false });
    await vi.waitFor(() => expect(proxy.dropped).toBeGreaterThan(0), {
      timeout: 5_000,
    });

    proxy.up();
    await vi.waitFor(() => readyz().expect(200, READY), {
      timeout: QUERY_TIMEOUT_MS + RETRY_FIRST_DELAY_MS + 5_000,
      interval: 200,
    });
  }, 30_000);

  it("drops the dead pool client and stays ready on fresh connections", async () => {
    proxy.up();
    app = await createTestApp({ waitForDatabase: false });
    await vi.waitFor(() => readyz().expect(200, READY), {
      timeout: 15_000,
      interval: 100,
    });

    proxy.blackhole();
    // The check on the dead client times out (DATABASE_CHECK_TIMEOUT_MS).
    const down = await readyz().expect(503);
    expect(down.body).toEqual({
      status: "not_ready",
      checks: [{ name: "database", ok: false, error: "timeout" }],
    });

    // The timed-out query ends, the pool removes its client, and checks run
    // on fresh connections from then on.
    await vi.waitFor(() => expect(proxy.dropped).toBe(0), {
      timeout: QUERY_TIMEOUT_MS + 5_000,
      interval: 200,
    });
    await readyz().expect(200, READY);
    await readyz().expect(200, READY);
  }, 30_000);
});

describe("shutdown while the connection is being opened", () => {
  it("destroys a DataSource whose initialize() finishes during close", async () => {
    proxy.stall();
    const app = await createTestApp({ waitForDatabase: false });
    await vi.waitFor(() => expect(proxy.accepted).toBeGreaterThan(0));

    const closing = app.close();
    await new Promise((r) => setTimeout(r, 100));
    // The held connection now completes: initialize() succeeds mid-close.
    proxy.up();
    await closing;

    expect(app.get(DataSource).isInitialized).toBe(false);
    await vi.waitFor(() => expect(proxy.open).toBe(0), { timeout: 5_000 });
    const accepted = proxy.accepted;
    await new Promise((r) => setTimeout(r, 1_500));
    expect(proxy.accepted).toBe(accepted);
  }, 20_000);

  it("stops retrying after close when the attempt in flight fails", async () => {
    proxy.stall();
    const app = await createTestApp({ waitForDatabase: false });
    await vi.waitFor(() => expect(proxy.accepted).toBeGreaterThan(0));

    const closing = app.close();
    proxy.down();
    await closing;

    expect(app.get(DataSource).isInitialized).toBe(false);
    const accepted = proxy.accepted;
    // Longer than the first retry delay (1 s).
    await new Promise((r) => setTimeout(r, 2_000));
    expect(proxy.accepted).toBe(accepted);
    expect(proxy.open).toBe(0);
  }, 20_000);
});
