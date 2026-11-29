import type { z } from "zod";
import type { apiConfigSchema, workerConfigSchema } from "./config.schema.js";

/** Parsed wallet-api config. */
export type ApiConfig = z.output<typeof apiConfigSchema>;

/** Parsed wallet-worker config. */
export type WorkerConfig = z.output<typeof workerConfigSchema>;

/** DI token of the parsed `ApiConfig`. */
export const API_CONFIG = Symbol("API_CONFIG");

/** DI token of the parsed `WorkerConfig`. */
export const WORKER_CONFIG = Symbol("WORKER_CONFIG");
