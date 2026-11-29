import { Module } from "@nestjs/common";
import { WALLET_MODULES } from "./app.module.js";
import { PlatformConfigModule } from "./platform/config.module.js";
import { ProbeServer } from "./platform/probe-server.service.js";

/**
 * Composition root of the worker runnable (`worker.ts`). Jobs land in later
 * stories; the probe server is registered only here.
 */
@Module({
  imports: [PlatformConfigModule.forWorker(), ...WALLET_MODULES],
  providers: [ProbeServer],
})
export class WorkerModule {}
