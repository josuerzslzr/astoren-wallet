// Vitest globalSetup (CAP-8): starts PostgreSQL 18 once per run, migrates a
// template database with the real `dist/migrate.js` (the same role bootstrap
// and migrations as the migration Job) and provides its coordinates to every
// test file. `database.setup.ts` clones a fresh database per file from it.
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import pg from "pg";
import type { TestProject } from "vitest/node";
import type { DatabaseInfo } from "./database.js";

const MIGRATE = path.resolve(import.meta.dirname, "../../dist/migrate.js");

export default async function setup(project: TestProject) {
  const container = await new PostgreSqlContainer("postgres:18")
    .withUsername("master")
    .withPassword("master-test-password")
    .withDatabase("postgres")
    .start();

  const info: DatabaseInfo = {
    host: container.getHost(),
    port: container.getPort(),
    masterUser: "master",
    masterPassword: "master-test-password",
    appUser: "wallet_app",
    appPassword: "app-test-password",
    template: "wallet_template",
  };

  try {
    const client = new pg.Client({
      host: info.host,
      port: info.port,
      user: info.masterUser,
      password: info.masterPassword,
      database: "postgres",
    });
    await client.connect();
    try {
      await client.query(`CREATE DATABASE ${info.template}`);
    } finally {
      await client.end();
    }
    await migrate(info);
  } catch (error) {
    // Teardown is only returned on success: stop the container here.
    await container.stop();
    throw error;
  }
  project.provide("database", info);

  return async () => {
    await container.stop();
  };
}

/** Runs the built migrate entry point against the template database. */
async function migrate(info: DatabaseInfo): Promise<void> {
  const child = spawn(process.execPath, [MIGRATE], {
    env: {
      PATH: process.env.PATH ?? "",
      APP_ENV: "local",
      LOG_LEVEL: "error",
      DB_HOST: info.host,
      DB_PORT: String(info.port),
      DB_NAME: info.template,
      DB_USER: info.appUser,
      DB_PASSWORD: info.appPassword,
      DB_MASTER_USER: info.masterUser,
      DB_MASTER_PASSWORD: info.masterPassword,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  child.stdout.setEncoding("utf8").on("data", (d: string) => (output += d));
  child.stderr.setEncoding("utf8").on("data", (d: string) => (output += d));
  const [code] = (await once(child, "close")) as [number | null];
  if (code !== 0) {
    throw new Error(
      `migrating the template database failed (exit ${code}); is dist/ built?\n${output}`,
    );
  }
}
