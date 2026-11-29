import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from "@nestjs/common";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { once } from "node:events";
import { WORKER_CONFIG, type WorkerConfig } from "./config.types.js";
import { HealthService } from "./health.service.js";

const logger = new Logger("platform");

/**
 * The worker's probe server on `HEALTH_PORT` (CAP-9): plain `node:http`
 * serving `GET /healthz` and `GET /readyz` only. Registered by the worker's
 * root module alone; its open socket also keeps the worker process alive.
 */
@Injectable()
export class ProbeServer
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  private server?: Server;

  constructor(
    @Inject(WORKER_CONFIG) private readonly config: WorkerConfig,
    private readonly health: HealthService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    const server = createServer((req, res) => void this.handle(req, res));
    server.listen(this.config.HEALTH_PORT);
    await once(server, "listening");
    this.server = server;
    logger.log("probe server listening", { port: this.config.HEALTH_PORT });
  }

  async onApplicationShutdown(): Promise<void> {
    const server = this.server;
    if (!server) return;
    this.server = undefined;
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
  }

  private async handle(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const path = (req.url ?? "").split("?")[0];
    if (req.method === "GET" && path === "/healthz") {
      return send(res, 200, this.health.liveness());
    }
    if (req.method === "GET" && path === "/readyz") {
      try {
        const readiness = await this.health.readiness();
        return send(res, readiness.status === "ready" ? 200 : 503, readiness);
      } catch (error) {
        logger.error("readiness failed", (error as Error).stack);
        return send(res, 503, { status: "not_ready", checks: [] });
      }
    }
    send(res, 404, { status: "not_found" });
  }
}

function send(res: ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(json),
  });
  res.end(json);
}
