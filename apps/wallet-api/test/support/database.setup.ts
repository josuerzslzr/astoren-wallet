// Vitest setupFile (CAP-8): gives each test file a fresh database cloned
// from the migrated template, and points the `DB_*` variables at it as the
// app role. Dropped after the file's tests.
import { databaseInfo, uniqueName, withMaster } from "./database.js";

const name = uniqueName("wallet_test");

beforeAll(async () => {
  const info = databaseInfo();
  await withMaster(async (client) => {
    // Concurrent clones of one template can collide while another clone is
    // still reading it (55006 object_in_use); retry briefly.
    for (let attempt = 1; ; attempt++) {
      try {
        await client.query(`CREATE DATABASE ${name} TEMPLATE ${info.template}`);
        return;
      } catch (error) {
        if ((error as { code?: string }).code !== "55006" || attempt >= 20) {
          throw error;
        }
        await new Promise((r) => setTimeout(r, 100));
      }
    }
  });
  Object.assign(process.env, {
    DB_HOST: info.host,
    DB_PORT: String(info.port),
    DB_NAME: name,
    DB_USER: info.appUser,
    DB_PASSWORD: info.appPassword,
  });
});

afterAll(async () => {
  await withMaster((client) =>
    client.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`),
  );
});
