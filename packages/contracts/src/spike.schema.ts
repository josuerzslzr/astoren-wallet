import { z } from "zod";

/**
 * Sample request body for the Story 1.1 OpenAPI spike route (`POST /spike/echo`).
 * Throwaway: removed with the spike route in Story 1.6, when `/me` lands.
 */
export const spikeEchoRequestSchema = z
  .object({
    message: z.string().min(1).max(200).describe("Text to echo back"),
    count: z
      .int()
      .min(1)
      .max(10)
      .default(1)
      .describe("How many times to repeat it"),
  })
  .meta({ id: "SpikeEchoRequest" });

export type SpikeEchoRequest = z.infer<typeof spikeEchoRequestSchema>;

/** Response body of the spike route, wrapped in the success envelope. */
export const spikeEchoResponseSchema = z
  .object({
    echoed: z.array(z.string()).describe("The message, `count` times"),
  })
  .meta({ id: "SpikeEchoResponse" });

export type SpikeEchoResponse = z.infer<typeof spikeEchoResponseSchema>;
