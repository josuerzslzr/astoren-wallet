import { Global, Module, type DynamicModule } from "@nestjs/common";
import {
  apiConfigProvider,
  databaseConfigProvider,
  workerConfigProvider,
} from "./config.service.js";
import { API_CONFIG, DATABASE_CONFIG, WORKER_CONFIG } from "./config.types.js";

/**
 * Provides the parsed config token of a runnable to every module. Global, so
 * any module's providers can `@Inject(API_CONFIG)` / `@Inject(WORKER_CONFIG)`
 * without importing it. Each root imports the variant for its runnable. Both
 * variants also export `DATABASE_CONFIG`, the runnable's database variables,
 * which `PlatformModule`'s DataSource reads.
 */
@Global()
@Module({})
export class PlatformConfigModule {
  /** `API_CONFIG` and `DATABASE_CONFIG`, for wallet-api's root module. */
  static forApi(): DynamicModule {
    return {
      module: PlatformConfigModule,
      providers: [apiConfigProvider, databaseConfigProvider(API_CONFIG)],
      exports: [API_CONFIG, DATABASE_CONFIG],
    };
  }

  /** `WORKER_CONFIG` and `DATABASE_CONFIG`, for the worker's root module. */
  static forWorker(): DynamicModule {
    return {
      module: PlatformConfigModule,
      providers: [workerConfigProvider, databaseConfigProvider(WORKER_CONFIG)],
      exports: [WORKER_CONFIG, DATABASE_CONFIG],
    };
  }
}
