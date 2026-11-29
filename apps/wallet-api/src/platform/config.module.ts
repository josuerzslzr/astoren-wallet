import { Global, Module, type DynamicModule } from "@nestjs/common";
import { apiConfigProvider, workerConfigProvider } from "./config.service.js";
import { API_CONFIG, WORKER_CONFIG } from "./config.types.js";

/**
 * Provides the parsed config token of a runnable to every module. Global, so
 * any module's providers can `@Inject(API_CONFIG)` / `@Inject(WORKER_CONFIG)`
 * without importing it. Each root imports the variant for its runnable.
 */
@Global()
@Module({})
export class PlatformConfigModule {
  /** `API_CONFIG`, for wallet-api's root module. */
  static forApi(): DynamicModule {
    return {
      module: PlatformConfigModule,
      providers: [apiConfigProvider],
      exports: [API_CONFIG],
    };
  }

  /** `WORKER_CONFIG`, for the worker's root module. */
  static forWorker(): DynamicModule {
    return {
      module: PlatformConfigModule,
      providers: [workerConfigProvider],
      exports: [WORKER_CONFIG],
    };
  }
}
