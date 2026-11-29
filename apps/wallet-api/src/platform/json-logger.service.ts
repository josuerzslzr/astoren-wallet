import { ConsoleLogger, type LogLevel } from "@nestjs/common";
import { currentCorrelationId } from "./request-context.service.js";

/** `LOG_LEVEL` values (runtime-conventions.md § Config). */
export type LogLevelName = "error" | "warn" | "info" | "debug";

/** Nest levels enabled at each `LOG_LEVEL`, lowest volume first. */
const NEST_LEVELS: Record<LogLevelName, LogLevel[]> = {
  error: ["fatal", "error"],
  warn: ["fatal", "error", "warn"],
  info: ["fatal", "error", "warn", "log"],
  debug: ["fatal", "error", "warn", "log", "debug", "verbose"],
};

/** Level names written to the log: Nest's `log` is `info`. */
const LEVEL_NAMES: Record<LogLevel, string> = {
  fatal: "fatal",
  error: "error",
  warn: "warn",
  log: "info",
  debug: "debug",
  verbose: "debug",
};

/**
 * Fragments that mark a key as secret wherever they appear in it (AD-24,
 * runtime-conventions.md § Logging): `accessToken`, `x-signature`, `x-api-key`,
 * `set-cookie`, `payoutIban`, `account_number`, … Keys are compared
 * lower-cased with `-`, `_` and other separators removed.
 */
const SECRET_FRAGMENTS = [
  "authorization",
  "cookie",
  "password",
  "token",
  "secret",
  "apikey",
  "signature",
  // Payout details (AD-24): bank account data under any name.
  "payout",
  "iban",
  "accountnumber",
  "accountholder",
  "accountname",
];
/**
 * Secret codes matched as whole keys. Other `*Code` keys (`returnCode`,
 * `statusCode`, bare `code`, SQLSTATE) are diagnostic and stay readable.
 */
const SECRET_CODE_KEYS = new Set([
  "withdrawalcode",
  "verificationcode",
  "otp",
  "otpcode",
  "totp",
]);
const CENSOR = "[REDACTED]";

/**
 * Whether a key's value is masked: it contains a secret fragment, or is one
 * of the secret code keys (`withdrawalCode`, `verificationCode`, `otp`,
 * `otpCode`, `totp`).
 */
export function isSecretKey(key: string): boolean {
  const normalized = key.toLowerCase().replace(/[^a-z0-9]/g, "");
  if (SECRET_FRAGMENTS.some((f) => normalized.includes(f))) return true;
  return SECRET_CODE_KEYS.has(normalized);
}

/**
 * IBAN candidates: country code, check digits, then 11–30 characters, either
 * compact or printed in groups of four. Case-insensitive, since users type
 * them in any case.
 */
const IBAN_CANDIDATE =
  /\b[A-Z]{2}\d{2}(?:[A-Z0-9]{11,30}|(?: [A-Z0-9]{4}){2,7}(?: [A-Z0-9]{1,4})?)\b/gi;

/**
 * Masks every IBAN inside a string, whatever key holds it or text surrounds
 * it, so an IBAN under an innocent key (`destination`, `note`) is still
 * hidden. Candidates must pass the ISO 13616 mod-97 check, so ids and hashes
 * that only look like an IBAN stay readable.
 */
export function maskIbans(text: string): string {
  return text.replace(IBAN_CANDIDATE, (match) =>
    isValidIban(match) ? CENSOR : match,
  );
}

function isValidIban(candidate: string): boolean {
  const compact = candidate.replace(/ /g, "").toUpperCase();
  if (compact.length < 15 || compact.length > 34) return false;
  const rearranged = compact.slice(4) + compact.slice(0, 4);
  let remainder = 0;
  for (const char of rearranged) {
    const digits =
      char >= "A" && char <= "Z" ? String(char.charCodeAt(0) - 55) : char;
    for (const digit of digits)
      remainder = (remainder * 10 + Number(digit)) % 97;
  }
  return remainder === 1;
}

/**
 * The app logger of both runnables: one JSON object per line on stdout with
 * `level`, `msg`, `module`, `correlationId` (inside a request or job scope),
 * `time` and any structured fields, with secrets masked.
 *
 * Builds on Nest 12's `ConsoleLogger` JSON mode and reshapes its record
 * (`message`/`context`/`timestamp`/`pid`) in `getJsonLogObject()`.
 */
export class JsonLogger extends ConsoleLogger {
  constructor(level: LogLevelName) {
    super({
      json: true,
      logLevels: NEST_LEVELS[level],
      // Only switches Nest's redaction step on; `redact()` below replaces it,
      // because Nest matches whole keys and skips nothing we need.
      redact: ["authorization"],
      flattenParams: true,
    });
  }

  /** Every line goes to stdout, errors included (AD-24). */
  protected override printAsJson(
    message: unknown,
    options: Parameters<ConsoleLogger["printAsJson"]>[1],
  ): void {
    super.printAsJson(message, { ...options, writeStreamType: "stdout" });
  }

  protected override getJsonLogObject(
    message: unknown,
    options: Parameters<ConsoleLogger["getJsonLogObject"]>[1],
  ): ReturnType<ConsoleLogger["getJsonLogObject"]> {
    const nest = super.getJsonLogObject(message, options);
    const record: Record<string, unknown> = {
      level: LEVEL_NAMES[nest.level],
      msg: nest.message,
      module: nest.context,
      correlationId: currentCorrelationId(),
      time: new Date(nest.timestamp).toISOString(),
    };
    // Structured fields (flattened params, `stack`, `error`) follow; `pid`
    // and the renamed Nest keys are dropped. Framework fields win collisions.
    const renamed = new Set([
      "level",
      "pid",
      "timestamp",
      "message",
      "context",
    ]);
    for (const [key, value] of Object.entries(nest)) {
      if (!renamed.has(key) && !(key in record)) record[key] = value;
    }
    // Typed as Nest's record so the protected signature still matches; the
    // serializer only reads the object's own keys.
    return record as ReturnType<ConsoleLogger["getJsonLogObject"]>;
  }

  /** Masks secret keys and IBANs at any depth (see `isSecretKey`, `maskIbans`). */
  protected override redact(value: unknown): unknown {
    return mask(value, new Map());
  }
}

/**
 * Masks IBANs in strings and the values of secret keys in plain objects,
 * arrays, class instances, `Map`s, `Set`s and errors (own properties and
 * `cause`). Copies only what
 * changes; never mutates the input. A changed class instance becomes a plain
 * object of its own properties; a changed error keeps its prototype.
 */
function mask(value: unknown, done: Map<object, unknown>): unknown {
  if (typeof value === "string") return maskIbans(value);
  if (value === null || typeof value !== "object") return value;
  // An object referenced twice gets the same masked copy; a cycle back to an
  // object still being visited is left as is (the serializer marks it).
  if (done.has(value)) return done.get(value);
  done.set(value, value);
  const result = maskObject(value, done);
  done.set(value, result);
  return result;
}

function maskObject(value: object, done: Map<object, unknown>): unknown {
  if (Array.isArray(value)) {
    const items: unknown[] = value;
    const masked = items.map((item) => mask(item, done));
    return masked.some((m, i) => m !== items[i]) ? masked : value;
  }
  if (value instanceof Map) {
    let changed = false;
    const copy = new Map<unknown, unknown>();
    for (const [key, item] of value as Map<unknown, unknown>) {
      const masked =
        typeof key === "string" && isSecretKey(key) ? CENSOR : mask(item, done);
      if (masked !== item) changed = true;
      copy.set(key, masked);
    }
    return changed ? copy : value;
  }
  if (value instanceof Set) {
    const items = [...(value as Set<unknown>)];
    const masked = items.map((item) => mask(item, done));
    return masked.some((m, i) => m !== items[i]) ? new Set(masked) : value;
  }
  if (value instanceof Error) {
    const own: Record<string, unknown> = { ...value };
    if ("cause" in value) own.cause = value.cause;
    const masked = maskEntries(own, done);
    if (!masked) return value;
    const copy = Object.create(Object.getPrototypeOf(value) as object) as Error;
    Object.defineProperties(copy, {
      name: { value: value.name, writable: true, configurable: true },
      message: { value: value.message, writable: true, configurable: true },
      stack: { value: value.stack, writable: true, configurable: true },
    });
    return Object.assign(copy, masked);
  }
  if (value instanceof Date || ArrayBuffer.isView(value)) return value;
  const masked = maskEntries(value as Record<string, unknown>, done);
  if (!masked) return value;
  return Object.getPrototypeOf(value) === Object.prototype
    ? masked
    : { ...masked };
}

/** A masked copy of the own enumerable entries, or `undefined` if none change. */
function maskEntries(
  value: Record<string, unknown>,
  done: Map<object, unknown>,
): Record<string, unknown> | undefined {
  let changed = false;
  const copy: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    const masked = isSecretKey(key) ? CENSOR : mask(item, done);
    if (masked !== item) changed = true;
    copy[key] = masked;
  }
  return changed ? copy : undefined;
}
