import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * The ten AD-3 module schemas and the app role's rights on them
 * (database-and-deploy.md § Roles and grants). No tables.
 *
 * The app role (`DB_USER`) gets `USAGE` on each schema, and default
 * privileges make every table and sequence the master later creates there
 * DML-usable by it. It gets no `CREATE` on any schema (temporary tables stay
 * allowed through PUBLIC) and nothing on TypeORM's
 * `public.migrations`. Its name comes from the `astoren.app_role` setting
 * that migrate's master connection sets, never a literal.
 *
 * Never edit this file once merged: add a new migration instead.
 */
export class InitialSchemas1795986589827 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      DECLARE
        app_role text := current_setting('astoren.app_role');
        module text;
      BEGIN
        FOREACH module IN ARRAY ARRAY[
          'identity', 'ledger', 'exchange', 'deposits', 'withdrawals',
          'transfers', 'notifications', 'history', 'partners', 'platform'
        ] LOOP
          EXECUTE format('CREATE SCHEMA %I', module);
          EXECUTE format('GRANT USAGE ON SCHEMA %I TO %I', module, app_role);
          EXECUTE format(
            'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I '
            'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO %I',
            current_user, module, app_role
          );
          EXECUTE format(
            'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I '
            'GRANT USAGE ON SEQUENCES TO %I',
            current_user, module, app_role
          );
        END LOOP;
      END
      $$`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DO $$
      DECLARE
        app_role text := current_setting('astoren.app_role');
        module text;
      BEGIN
        FOREACH module IN ARRAY ARRAY[
          'identity', 'ledger', 'exchange', 'deposits', 'withdrawals',
          'transfers', 'notifications', 'history', 'partners', 'platform'
        ] LOOP
          EXECUTE format(
            'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I '
            'REVOKE USAGE ON SEQUENCES FROM %I',
            current_user, module, app_role
          );
          EXECUTE format(
            'ALTER DEFAULT PRIVILEGES FOR ROLE %I IN SCHEMA %I '
            'REVOKE SELECT, INSERT, UPDATE, DELETE ON TABLES FROM %I',
            current_user, module, app_role
          );
          EXECUTE format('REVOKE USAGE ON SCHEMA %I FROM %I', module, app_role);
          EXECUTE format('DROP SCHEMA %I', module);
        END LOOP;
      END
      $$`);
  }
}
