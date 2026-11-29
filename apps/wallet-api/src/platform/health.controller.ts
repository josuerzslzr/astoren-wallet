import { Controller, Get, ServiceUnavailableException } from "@nestjs/common";
import { ApiExcludeController } from "@nestjs/swagger";
import { HealthService } from "./health.service.js";
import type { LivenessBody, ReadinessBody } from "./health.types.js";
import { RawResponse } from "./raw-response.decorator.js";

/**
 * Kubernetes probes of wallet-api (CAP-9). Not user-facing, so unwrapped and
 * left out of the OpenAPI document. A failed readiness throws an
 * `HttpException` carrying the body, which Nest's default filter writes as is
 * with status 503 (controllers stay off `@Res()`).
 */
@ApiExcludeController()
@RawResponse()
@Controller()
export class HealthController {
  constructor(private readonly health: HealthService) {}

  @Get("healthz")
  healthz(): LivenessBody {
    return this.health.liveness();
  }

  @Get("readyz")
  async readyz(): Promise<ReadinessBody> {
    const readiness = await this.health.readiness();
    if (readiness.status !== "ready") {
      throw new ServiceUnavailableException(readiness);
    }
    return readiness;
  }
}
