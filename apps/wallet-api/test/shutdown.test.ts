import {
  Controller,
  Get,
  Inject,
  Injectable,
  type INestApplication,
  type INestApplicationContext,
  type OnApplicationShutdown,
  type OnModuleDestroy,
} from "@nestjs/common";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { DataSource } from "typeorm";
import {
  enableGracefulShutdown,
  SHUTDOWN_SIGNALS,
  ShutdownService,
} from "../src/platform/shutdown.service.js";
import { createTestApp } from "./support/http-app.js";

describe("enableGracefulShutdown", () => {
  const before = new Map(
    SHUTDOWN_SIGNALS.map((s) => [s, process.listeners(s)] as const),
  );

  afterEach(() => {
    vi.restoreAllMocks();
    // Drop the listeners this test added.
    for (const signal of SHUTDOWN_SIGNALS) {
      for (const listener of process.listeners(signal)) {
        if (!before.get(signal)?.includes(listener)) {
          process.removeListener(signal, listener);
        }
      }
    }
  });

  function fakeApp() {
    const state = new ShutdownService();
    const app = {
      get: vi.fn(() => state),
      enableShutdownHooks: vi.fn(),
    };
    return { state, app };
  }

  it("uses Nest's shutdown hooks with process exit on SIGTERM and SIGINT", () => {
    const { app } = fakeApp();
    enableGracefulShutdown(app as unknown as INestApplicationContext);
    expect(app.enableShutdownHooks).toHaveBeenCalledWith(
      ["SIGTERM", "SIGINT"],
      { useProcessExit: true },
    );
  });

  it("flips readiness at once and forces exit 1 when draining stalls", async () => {
    const exit = vi
      .spyOn(process, "exit")
      .mockImplementation((() => undefined) as never);
    const { state, app } = fakeApp();
    enableGracefulShutdown(app as unknown as INestApplicationContext, 30);

    expect(state.isShuttingDown).toBe(false);
    process.emit("SIGTERM", "SIGTERM");
    expect(state.isShuttingDown).toBe(true);
    expect(exit).not.toHaveBeenCalled();

    await new Promise((r) => setTimeout(r, 80));
    expect(exit).toHaveBeenCalledWith(1);
  });
});

/** Records the order of the shutdown events the Story 1.3 handoff relies on. */
const events: string[] = [];
let releaseSlow: () => void = () => {};

@Controller("slow")
class SlowController {
  @Get()
  async slow() {
    events.push("request started");
    await new Promise<void>((r) => (releaseSlow = r));
    events.push("request finished");
    return { done: true };
  }
}

/** Stands in for the TypeORM pool Story 1.3 adds. */
@Injectable()
class FakePool implements OnModuleDestroy, OnApplicationShutdown {
  onModuleDestroy() {
    events.push("onModuleDestroy");
  }
  onApplicationShutdown() {
    events.push("onApplicationShutdown (pool closes here)");
  }
}

describe("Nest 12 shutdown order (Story 1.3 handoff)", () => {
  let app: INestApplication;
  /** The test's own `app.close()`, once it has started one. */
  let closing: Promise<void> | undefined;

  beforeEach(async () => {
    events.length = 0;
    releaseSlow = () => {};
    closing = undefined;
    app = await createTestApp({
      extra: { controllers: [SlowController], providers: [FakePool] },
    });
    await app.listen(0, "127.0.0.1");
  });

  // Runs even when an assertion fails: a held request would keep the close
  // pending, so release it first, then wait for the close the test started
  // (or start one).
  afterEach(async () => {
    releaseSlow();
    await (closing ?? app.close());
  });

  it("drains in-flight requests before onApplicationShutdown runs", async () => {
    const { port } = (app.getHttpServer() as Server).address() as AddressInfo;
    const response = fetch(`http://127.0.0.1:${port}/api/slow`);
    await vi.waitFor(() => expect(events).toContain("request started"));

    closing = app.close();
    await new Promise((r) => setTimeout(r, 50));
    // The HTTP server is waiting for the request; the pool is still open.
    expect(events).not.toContain("onApplicationShutdown (pool closes here)");

    const releasedAt = Date.now();
    releaseSlow();
    expect((await response).status).toBe(200);
    await closing;
    // The finished request's keep-alive socket is closed at once, not after
    // the client's or the server's keep-alive timeout (seconds).
    expect(Date.now() - releasedAt).toBeLessThan(1_000);
    expect(events).toEqual([
      "request started",
      "onModuleDestroy",
      "request finished",
      "onApplicationShutdown (pool closes here)",
    ]);
  });
});

/** Records the order of a DB-backed request and the DataSource's destroy. */
const dbEvents: string[] = [];
let releaseDb: () => void = () => {};

@Controller("db-slow")
class DbSlowController {
  constructor(@Inject(DataSource) private readonly dataSource: DataSource) {}

  @Get()
  async slow() {
    dbEvents.push("request started");
    await new Promise<void>((r) => (releaseDb = r));
    // Runs after close has begun: the pool must still be open.
    const rows =
      await this.dataSource.query<{ one: number }[]>("SELECT 1 AS one");
    dbEvents.push("query finished");
    return { one: rows[0].one };
  }
}

describe("DataSource close order (CAP-7)", () => {
  let app: INestApplication;
  let closing: Promise<void> | undefined;

  beforeEach(async () => {
    dbEvents.length = 0;
    releaseDb = () => {};
    closing = undefined;
    app = await createTestApp({ extra: { controllers: [DbSlowController] } });
    await app.listen(0, "127.0.0.1");
    const dataSource = app.get(DataSource);
    const destroy = dataSource.destroy.bind(dataSource);
    vi.spyOn(dataSource, "destroy").mockImplementation(() => {
      dbEvents.push("data source destroyed");
      return destroy();
    });
  });

  afterEach(async () => {
    releaseDb();
    await (closing ?? app.close());
    vi.restoreAllMocks();
  });

  it("destroys the pool only after an in-flight request's query has finished", async () => {
    const { port } = (app.getHttpServer() as Server).address() as AddressInfo;
    const response = fetch(`http://127.0.0.1:${port}/api/db-slow`);
    await vi.waitFor(() => expect(dbEvents).toContain("request started"));

    closing = app.close();
    await new Promise((r) => setTimeout(r, 50));
    expect(dbEvents).not.toContain("data source destroyed");

    releaseDb();
    const res = await response;
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ returnCode: 0, body: { one: 1 } });
    await closing;
    expect(dbEvents).toEqual([
      "request started",
      "query finished",
      "data source destroyed",
    ]);
    expect(app.get(DataSource).isInitialized).toBe(false);
  });
});
