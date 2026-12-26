import { MigrationInterface, QueryRunner } from 'typeorm';

// Customer's Settings toggle for reminder emails/pushes (engagement nudges).
export class AddEngagementOptOutToUsers1786829000000 implements MigrationInterface {
  name = 'AddEngagementOptOutToUsers1786829000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" ADD COLUMN "engagement_opt_out" boolean NOT NULL DEFAULT false`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" DROP COLUMN "engagement_opt_out"`,
    );
  }
}
