// CAP-1, CAP-8: the migrated schema and the app role's rights, checked on
// this file's database (cloned from the template dist/migrate.js migrated).
import { readdirSync } from "node:fs";
import path from "node:path";
import type pg from "pg";
import { appClient, masterClient } from "./support/database.js";

const MODULE_SCHEMAS = [
  "identity",
  "ledger",
  "exchange",
  "deposits",
  "withdrawals",
  "transfers",
  "notifications",
  "history",
  "partners",
  "platform",
];

const MIGRATION_FILES = readdirSync(
  path.resolve(import.meta.dirname, "../dist/migrations"),
).filter((f) => f.endsWith(".js"));

/** The SQLSTATE a query fails with, or undefined if it succeeds. */
async function failureCode(
  client: pg.Client,
  sql: string,
): Promise<string | undefined> {
  try {
    await client.query(sql);
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  }
}

describe("migrated database", () => {
  let master: pg.Client;
  let app: pg.Client;

  beforeAll(async () => {
    master = await masterClient();
    app = await appClient();
  });

  afterAll(async () => {
    await app?.end();
    await master?.end();
  });

  it("has the ten AD-3 module schemas and no tables in them", async () => {
    const { rows } = await master.query<{ nspname: string }>(
      "SELECT nspname FROM pg_namespace WHERE nspname = ANY($1)",
      [MODULE_SCHEMAS],
    );
    expect(rows.map((r) => r.nspname).sort()).toEqual(
      [...MODULE_SCHEMAS].sort(),
    );
    const tables = await master.query(
      "SELECT 1 FROM pg_tables WHERE schemaname = ANY($1)",
      [MODULE_SCHEMAS],
    );
    expect(tables.rowCount).toBe(0);
  });

  it("records one row per migration in public.migrations", async () => {
    const { rows } = await master.query<{ name: string }>(
      "SELECT name FROM public.migrations ORDER BY id",
    );
    expect(MIGRATION_FILES.length).toBeGreaterThan(0);
    expect(rows).toHaveLength(MIGRATION_FILES.length);
    expect(rows[0].name).toMatch(/^InitialSchemas\d{13}$/);
  });

  it("lets the app role read and write a table a later migration creates", async () => {
    // As a later migration would: master creates the table.
    await master.query(
      "CREATE TABLE ledger.probe (id bigserial PRIMARY KEY, note text NOT NULL)",
    );
    try {
      const inserted = await app.query<{ id: string }>(
        "INSERT INTO ledger.probe (note) VALUES ('a') RETURNING id",
      );
      expect(inserted.rows[0].id).toBe("1");
      await app.query("UPDATE ledger.probe SET note = 'b'");
      const read = await app.query<{ note: string }>(
        "SELECT note FROM ledger.probe",
      );
      expect(read.rows).toEqual([{ note: "b" }]);
      await app.query("DELETE FROM ledger.probe");
      expect((await app.query("SELECT 1 FROM ledger.probe")).rowCount).toBe(0);
    } finally {
      await master.query("DROP TABLE ledger.probe");
    }
  });

  it("refuses the app role any DDL", async () => {
    // 42501 insufficient_privilege.
    expect(await failureCode(app, "CREATE TABLE ledger.nope (id int)")).toBe(
      "42501",
    );
    expect(await failureCode(app, "CREATE TABLE public.nope (id int)")).toBe(
      "42501",
    );
    expect(await failureCode(app, "CREATE SCHEMA nope")).toBe("42501");
  });

  it("keeps the migrations table out of the app role's reach", async () => {
    expect(await failureCode(app, "SELECT * FROM public.migrations")).toBe(
      "42501",
    );
  });
});
