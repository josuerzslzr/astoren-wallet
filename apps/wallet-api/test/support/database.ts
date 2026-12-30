import { once } from "node:events";
import { connect, createServer, type Server, type Socket } from "node:net";
import pg from "pg";
import { inject } from "vitest";

/**
 * What `database.global.ts` provides to every test file: the PostgreSQL 18
 * container, its master user, the app role created by `dist/migrate.js` and
 * the migrated template database each file's database is cloned from.
 */
export interface DatabaseInfo {
  host: string;
  port: number;
  masterUser: string;
  masterPassword: string;
  appUser: string;
  appPassword: string;
  template: string;
}

declare module "vitest" {
  export interface ProvidedContext {
    database: DatabaseInfo;
  }
}

/** The container and roles of this test run. */
export function databaseInfo(): DatabaseInfo {
  return inject("database");
}

/** The database this test file runs against (set by `database.setup.ts`). */
export function currentDatabase(): string {
  const name = process.env.DB_NAME;
  if (!name)
    throw new Error("DB_NAME is not set; is database.setup.ts loaded?");
  return name;
}

/** A connected client as the master user (DDL), by default on this file's database. */
export async function masterClient(
  database = currentDatabase(),
): Promise<pg.Client> {
  const info = databaseInfo();
  const client = new pg.Client({
    host: info.host,
    port: info.port,
    user: info.masterUser,
    password: info.masterPassword,
    database,
  });
  await client.connect();
  return client;
}

/** A connected client as the app role (DML only) on this file's database. */
export async function appClient(
  database = currentDatabase(),
): Promise<pg.Client> {
  const info = databaseInfo();
  const client = new pg.Client({
    host: info.host,
    port: info.port,
    user: info.appUser,
    password: info.appPassword,
    database,
  });
  await client.connect();
  return client;
}

/** Runs `fn` with a master client on the maintenance database `postgres`. */
export async function withMaster<T>(
  fn: (client: pg.Client) => Promise<T>,
  database = "postgres",
): Promise<T> {
  const client = await masterClient(database);
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

/** The `DB_*` variables of this test file's database, for spawned runnables. */
export function databaseEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of [
    "DB_HOST",
    "DB_PORT",
    "DB_NAME",
    "DB_USER",
    "DB_PASSWORD",
  ]) {
    const value = process.env[name];
    if (value === undefined) throw new Error(`${name} is not set`);
    env[name] = value;
  }
  return env;
}

/** A unique, unquoted-safe database name. */
export function uniqueName(prefix: string): string {
  return `${prefix}_${process.pid}_${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * A TCP proxy in front of the container, so a test can take "the database"
 * away and bring it back without Testcontainers remapping ports.
 *
 * - `up`: new connections are piped to PostgreSQL (and stalled ones released).
 * - `down`: every socket is destroyed, open ones included; new connections
 *   are accepted and destroyed at once.
 * - `stall`: new connections are accepted and held without an answer, so a
 *   connection attempt stays in flight.
 * - `stallAfterAuth`: new connections are piped until the server's first
 *   ReadyForQuery (authentication done), then dropped silently both ways.
 * - `blackhole()`: open piped connections stop forwarding but stay open (a
 *   lost peer, no RST); new connections follow the current mode.
 */
export interface DbProxy {
  readonly host: string;
  readonly port: number;
  /** Connections accepted so far. */
  readonly accepted: number;
  /** Client sockets currently open. */
  readonly open: number;
  /** Dropped (black-holed) connections whose client socket is still open. */
  readonly dropped: number;
  up(): void;
  down(): void;
  stall(): void;
  stallAfterAuth(): void;
  blackhole(): void;
  close(): Promise<void>;
}

type ProxyMode = "up" | "down" | "stall" | "stallAfterAuth";

/** PostgreSQL backend message type of ReadyForQuery. */
const READY_FOR_QUERY = 0x5a;

interface Pair {
  client: Socket;
  upstream: Socket;
  dropped: boolean;
}

export async function startDbProxy(mode: ProxyMode = "up"): Promise<DbProxy> {
  const target = databaseInfo();
  const clients = new Set<Socket>();
  const upstreams = new Set<Socket>();
  const pairs = new Set<Pair>();
  let stalled: Socket[] = [];
  let accepted = 0;

  const pipe = (client: Socket, dropAfterAuth = false) => {
    const upstream = connect(target.port, target.host);
    const pair: Pair = { client, upstream, dropped: false };
    pairs.add(pair);
    upstreams.add(upstream);
    upstream.on("close", () => upstreams.delete(upstream));
    upstream.on("error", () => client.destroy());
    client.on("error", () => upstream.destroy());
    client.on("close", () => {
      pairs.delete(pair);
      upstream.destroy();
    });
    upstream.on("close", () => client.destroy());

    client.on("data", (chunk: Buffer) => {
      if (!pair.dropped) upstream.write(chunk);
    });
    let pending = Buffer.alloc(0);
    upstream.on("data", (chunk: Buffer) => {
      if (pair.dropped) return;
      if (!dropAfterAuth) {
        client.write(chunk);
        return;
      }
      // Forward whole backend messages up to the first ReadyForQuery.
      pending = Buffer.concat([pending, chunk]);
      let offset = 0;
      while (pending.length - offset >= 5) {
        const type = pending[offset];
        const end = offset + 1 + pending.readUInt32BE(offset + 1);
        if (pending.length < end) break;
        offset = end;
        if (type === READY_FOR_QUERY) {
          client.write(pending.subarray(0, offset));
          pair.dropped = true;
          return;
        }
      }
      client.write(pending.subarray(0, offset));
      pending = pending.subarray(offset);
    });
  };

  const server: Server = createServer((client) => {
    accepted += 1;
    clients.add(client);
    client.on("close", () => clients.delete(client));
    client.on("error", () => {});
    if (mode === "down") client.destroy();
    else if (mode === "stall") stalled.push(client);
    else pipe(client, mode === "stallAfterAuth");
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as { port: number };

  return {
    host: "127.0.0.1",
    port,
    get accepted() {
      return accepted;
    },
    get open() {
      return clients.size;
    },
    get dropped() {
      return [...pairs].filter((p) => p.dropped && !p.client.destroyed).length;
    },
    up() {
      mode = "up";
      const waiting = stalled.filter((s) => !s.destroyed);
      stalled = [];
      for (const client of waiting) pipe(client);
    },
    down() {
      mode = "down";
      stalled = [];
      for (const socket of [...clients, ...upstreams]) socket.destroy();
    },
    stall() {
      mode = "stall";
    },
    stallAfterAuth() {
      mode = "stallAfterAuth";
    },
    blackhole() {
      for (const pair of pairs) pair.dropped = true;
    },
    async close() {
      for (const socket of [...clients, ...upstreams]) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
