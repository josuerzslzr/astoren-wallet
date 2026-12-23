// CAP-10: spawns the built api (`dist/main.js`; turbo builds it before
// `test`), starts a request that is still in flight, sends SIGTERM and checks
// that the request completes, new connections are refused and the process
// exits 0. The readiness 503 during the drain is asserted in-process
// (health.test.ts): Nest closes the listener at once, so `/readyz` cannot be
// reached over a new connection (spec Decision 2026-11-28, drain probe).
import { ReturnCode } from "@astoren/contracts";
import { once } from "node:events";
import { request as httpRequest } from "node:http";
import { connect } from "node:net";
import { FORCED_EXIT_AFTER_MS } from "../src/platform/shutdown.service.js";
import { databaseEnv } from "./support/database.js";
import {
  freePort,
  spawnBuilt,
  waitFor,
  type Spawned,
} from "./support/processes.js";

const baseEnv = () => ({
  APP_ENV: "local",
  LOG_LEVEL: "info",
  ...databaseEnv(),
});

/** Polls the worker's `/readyz` until it answers 200 (the database is connected). */
async function waitReady(port: number): Promise<Response> {
  let last: Response | undefined;
  await waitFor(
    async () => {
      last = await fetch(`http://127.0.0.1:${port}/readyz`);
      return last.status === 200;
    },
    15_000,
    "worker to be ready",
  );
  return last!;
}

/** Resolves true if a TCP connection to the port is accepted. */
function canConnect(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(port, "127.0.0.1");
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

/** Lines of the child's stdout, parsed; non-JSON lines fail the test. */
function jsonLines(run: Spawned): Record<string, unknown>[] {
  return run
    .stdout()
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as Record<string, unknown>);
}

describe("api graceful shutdown (spawned dist/main.js)", () => {
  let run: Spawned | undefined;

  afterEach(() => {
    if (run && run.child.exitCode === null) run.child.kill("SIGKILL");
    run = undefined;
  });

  it("finishes an in-flight request, refuses new connections and exits 0", async () => {
    const port = await freePort();
    run = spawnBuilt("main", { ...baseEnv(), PORT: String(port) });
    await waitFor(() => canConnect(port), 15_000, "api to listen");

    // The slow request: headers sent, body held back until after SIGTERM.
    // `Expect: 100-continue` makes the server answer `100 Continue` once it
    // has parsed the headers, so SIGTERM is sent only when the request is in
    // flight. A connection whose headers are not parsed yet counts as idle,
    // and `server.close()` would drop it (a fixed sleep made this flaky under load).
    const payload = JSON.stringify({ message: "drain", count: 3 });
    const req = httpRequest({
      host: "127.0.0.1",
      port,
      method: "POST",
      path: "/api/spike/echo",
      headers: {
        "content-type": "application/json",
        "content-length": Buffer.byteLength(payload),
        expect: "100-continue",
      },
    });
    const continued = once(req, "continue");
    const response = once(req, "response").then(async ([res]) => {
      const incoming = res as import("node:http").IncomingMessage;
      let body = "";
      for await (const chunk of incoming) body += String(chunk);
      return { status: incoming.statusCode, body: JSON.parse(body) as unknown };
    });
    req.flushHeaders();
    await continued;

    const signalledAt = Date.now();
    run.child.kill("SIGTERM");

    await waitFor(
      async () => !(await canConnect(port)),
      5_000,
      "listener to close",
    );

    req.end(payload);
    await expect(response).resolves.toEqual({
      status: 200,
      body: {
        returnCode: ReturnCode.Ok,
        body: { echoed: ["drain", "drain", "drain"] },
      },
    });

    const respondedAt = Date.now();
    expect(await run.exited).toBe(0);
    expect(Date.now() - signalledAt).toBeLessThan(FORCED_EXIT_AFTER_MS);
    // Drained: the exit follows the last response, not a keep-alive timeout.
    expect(Date.now() - respondedAt).toBeLessThan(2_000);

    const lines = jsonLines(run);
    expect(lines.some((l) => l.msg === "shutdown started")).toBe(true);
    expect(
      lines.some(
        (l) =>
          l.msg === "request" &&
          l.route === "/api/spike/echo" &&
          l.status === 200,
      ),
    ).toBe(true);
  }, 30_000);

  it("exits 0 promptly on SIGTERM when idle", async () => {
    const port = await freePort();
    run = spawnBuilt("main", { ...baseEnv(), PORT: String(port) });
    await waitFor(() => canConnect(port), 15_000, "api to listen");
    run.child.kill("SIGTERM");
    expect(await run.exited).toBe(0);
  }, 30_000);
});

describe("worker lifecycle (spawned dist/worker.js)", () => {
  it("honours LOG_LEVEL: at error, info lines are not written", async () => {
    const port = await freePort();
    const run = spawnBuilt("worker", {
      ...baseEnv(),
      LOG_LEVEL: "error",
      HEALTH_PORT: String(port),
    });
    try {
      await waitFor(() => canConnect(port), 15_000, "probe server to listen");
      await waitReady(port);
      run.child.kill("SIGTERM");
      expect(await run.exited).toBe(0);
      expect(run.stdout()).not.toContain("probe server listening");
    } finally {
      if (run.child.exitCode === null) run.child.kill("SIGKILL");
    }
  }, 30_000);

  it("serves probes on HEALTH_PORT, then closes them and exits 0 on SIGTERM", async () => {
    const port = await freePort();
    const run = spawnBuilt("worker", {
      ...baseEnv(),
      HEALTH_PORT: String(port),
    });
    try {
      await waitFor(() => canConnect(port), 15_000, "probe server to listen");
      const ready = await waitReady(port);
      expect(await ready.json()).toEqual({
        status: "ready",
        checks: [{ name: "database", ok: true }],
      });

      run.child.kill("SIGTERM");
      expect(await run.exited).toBe(0);
      expect(await canConnect(port)).toBe(false);
      expect(
        jsonLines(run).some((l) => l.msg === "probe server listening"),
      ).toBe(true);
    } finally {
      if (run.child.exitCode === null) run.child.kill("SIGKILL");
    }
  }, 30_000);
});
