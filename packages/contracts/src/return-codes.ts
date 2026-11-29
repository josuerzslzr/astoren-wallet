/**
 * Every returnCode the API answers with (AD-21). One code per error kind,
 * allocated inside the owning module's range (`RETURN_CODE_RANGES`). HTTP
 * statuses are a transport concern and live on wallet-api's error classes,
 * not here.
 */
export const ReturnCode = {
  /** Success. Set only by wallet-api's global success interceptor. */
  Ok: 0,
  /** A body, query or param failed its zod schema. Body: `ValidationErrorBody`. */
  ValidationFailed: 100,
  /** Reserved for the JWT guard (Story 1.6). */
  Unauthenticated: 101,
  /** The caller may not perform this action. */
  Forbidden: 102,
  /** No route matches the method and path. */
  RouteNotFound: 103,
  /** The request could not be parsed (invalid JSON, body too large, …). */
  MalformedRequest: 104,
  /** Any error that is not a typed error. Details only in the server log. */
  Unexpected: 199,
} as const;

export type ReturnCode = (typeof ReturnCode)[keyof typeof ReturnCode];

/** Inclusive returnCode range owned by each module (AD-21). */
export interface ReturnCodeRange {
  readonly min: number;
  readonly max: number;
}

/** The AD-21 module range table. 9xx is shared by notifications and history. */
export const RETURN_CODE_RANGES = {
  success: { min: 0, max: 0 },
  platform: { min: 100, max: 199 },
  identity: { min: 200, max: 299 },
  ledger: { min: 300, max: 399 },
  exchange: { min: 400, max: 499 },
  deposits: { min: 500, max: 599 },
  withdrawals: { min: 600, max: 699 },
  transfers: { min: 700, max: 799 },
  partners: { min: 800, max: 899 },
  notifications: { min: 900, max: 999 },
  history: { min: 900, max: 999 },
} as const satisfies Record<string, ReturnCodeRange>;

export type ReturnCodeModule = keyof typeof RETURN_CODE_RANGES;
