import { Body, Controller, Get, HttpCode, Post } from "@nestjs/common";
import {
  spikeEchoRequestSchema,
  spikeEchoResponseSchema,
  type SpikeEchoRequest,
  type SpikeEchoResponse,
} from "@astoren/contracts";
import { ApiEnvelope } from "./api-envelope.decorator.js";

/**
 * Story 1.1 OpenAPI spike route, kept as the sample of the Story 1.2
 * conventions: its body is validated by the zod `schema` route option, its
 * result is wrapped in the success envelope and `@ApiEnvelope` documents
 * both envelopes. Removed in Story 1.6, when `/me` lands.
 */
@Controller("spike")
export class SpikeController {
  @Post("echo")
  @HttpCode(200)
  @ApiEnvelope(spikeEchoResponseSchema)
  echo(
    @Body({ schema: spikeEchoRequestSchema }) body: SpikeEchoRequest,
  ): SpikeEchoResponse {
    return { echoed: Array.from({ length: body.count }, () => body.message) };
  }

  @Get("failure")
  @HttpCode(500)
  @ApiEnvelope(spikeEchoResponseSchema)
  failure(): SpikeEchoResponse {
    throw new Error("this is a controlled error test");
  }
}
