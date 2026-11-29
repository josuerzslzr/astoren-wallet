import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module.js";
import { setupOpenApi } from "./openapi.setup.js";
import { loadConfigOrExit, parseApiConfig } from "./platform/config.service.js";
import { applyHttpConventions } from "./platform/http-conventions.service.js";
import { JsonLogger } from "./platform/json-logger.service.js";
import { enableGracefulShutdown } from "./platform/shutdown.service.js";

/** api runnable: REST on `PORT`. */
async function bootstrap() {
  // Fails fast, exit 1, before Nest starts (AD-25).
  const config = loadConfigOrExit(() => parseApiConfig(process.env));
  const app = await NestFactory.create(AppModule, { bufferLogs: true });
  app.useLogger(new JsonLogger(config.LOG_LEVEL));
  applyHttpConventions(app);
  setupOpenApi(app);
  enableGracefulShutdown(app);
  await app.listen(config.PORT);
}
await bootstrap();
