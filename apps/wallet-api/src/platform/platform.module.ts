import { Module } from "@nestjs/common";
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from "@nestjs/core";
import { TypeOrmModule } from "@nestjs/typeorm";
import { DATABASE_CONFIG, type DatabaseConfig } from "./config.types.js";
import { createDataSourceOptions } from "./database/data-source.service.js";
import { DatabaseService } from "./database/database.service.js";
import { EnvelopeInterceptor } from "./envelope.interceptor.js";
import { EnvelopeExceptionFilter } from "./exception.filter.js";
import { HealthController } from "./health.controller.js";
import { HealthService } from "./health.service.js";
import { ShutdownService } from "./shutdown.service.js";
import { RawResponseGuard } from "./raw-response.guard.js";
import { SpikeController } from "./spike.controller.js";
import { createValidationPipe } from "./validation.js";

/**
 * AD-3 module holding the cross-cutting API conventions (Story 1.2): the
 * validation pipe, the success interceptor and the exception filter (global,
 * so both roots share them), health and shutdown state. Depends on no other
 * module.
 *
 * It also owns the app-role DataSource (Story 1.3): `@nestjs/typeorm` builds
 * it from `DATABASE_CONFIG` (exported by both roots' config module) with
 * `manualInitialization`, and `DatabaseService` connects it in the
 * background and registers the `database` readiness check. It lives here,
 * next to `HealthService`, so no extra module is needed to avoid a cycle.
 */
@Module({
  imports: [
    TypeOrmModule.forRootAsync({
      inject: [DATABASE_CONFIG],
      useFactory: (db: DatabaseConfig) => ({
        ...createDataSourceOptions(db, { as: "app" }),
        manualInitialization: true,
      }),
    }),
  ],
  controllers: [HealthController, SpikeController],
  providers: [
    HealthService,
    ShutdownService,
    DatabaseService,
    // Validation goes only through the Standard Schema `schema` route option (AD-22).
    { provide: APP_PIPE, useFactory: createValidationPipe },
    // Registered before any other global guard, so raw routes are marked first.
    { provide: APP_GUARD, useClass: RawResponseGuard },
    { provide: APP_INTERCEPTOR, useClass: EnvelopeInterceptor },
    { provide: APP_FILTER, useClass: EnvelopeExceptionFilter },
  ],
  exports: [HealthService, ShutdownService, DatabaseService],
})
export class PlatformModule {}
