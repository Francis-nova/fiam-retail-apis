import { MigrationInterface, QueryRunner } from 'typeorm';

// Sign-up with a NIN instead of a BVN, and the switch between the two:
// `signup_id_type` in app_settings (same table as the payment service's), which
// staff flip from the admin console without a redeploy.
export class AddSignupNin1786830000000 implements MigrationInterface {
  name = 'AddSignupNin1786830000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN "signup_nin_verified_at" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TYPE "otps_purpose_enum" ADD VALUE IF NOT EXISTS 'NIN_VERIFICATION'`,
    );
    await queryRunner.query(`
      CREATE TABLE "app_settings" (
        "key" character varying NOT NULL,
        "value" jsonb NOT NULL,
        "updated_at" TIMESTAMP NOT NULL DEFAULT now(),
        CONSTRAINT "PK_app_settings_key" PRIMARY KEY ("key")
      )
    `);
    await queryRunner.query(
      `INSERT INTO "app_settings" ("key","value") VALUES ('signup_id_type','"bvn"')`,
    );
  }

  // The enum value stays: Postgres can't drop one, and it is harmless unused.
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "app_settings"`);
    await queryRunner.query(
      `ALTER TABLE "users" DROP COLUMN "signup_nin_verified_at"`,
    );
  }
}
