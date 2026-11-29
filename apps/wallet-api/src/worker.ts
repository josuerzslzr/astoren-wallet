import { NestFactory } from "@nestjs/core";
import {
  loadConfigOrExit,
  parseWorkerConfig,
} from "./platform/config.service.js";
import { JsonLogger } from "./platform/json-logger.service.js";
import { enableGracefulShutdown } from "./platform/shutdown.service.js";
import { WorkerModule } from "./worker.module.js";

/**
 * Worker runnable: an application context with no REST listener (AD-1),
 * plus the probe server on `HEALTH_PORT`, whose socket keeps it alive.
 */
async function bootstrap() {
  // Fails fast, exit 1, before Nest starts (AD-25).
  const config = loadConfigOrExit(() => parseWorkerConfig(process.env));
  // Initializes the context too, so the probe server is listening on return.
  const app = await NestFactory.createApplicationContext(WorkerModule, {
    bufferLogs: true,
  });
  app.useLogger(new JsonLogger(config.LOG_LEVEL));
  enableGracefulShutdown(app);
}
await bootstrap();
