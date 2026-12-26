import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddEngagementSends1791200000000 implements MigrationInterface {
  name = 'AddEngagementSends1791200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "engagement_sends" (
        "id" uuid NOT NULL DEFAULT uuid_generate_v4(),
        "user_id" uuid NOT NULL,
        "rule" character varying(40) NOT NULL,
        "step" integer NOT NULL,
        "anchor_at" TIMESTAMP WITH TIME ZONE NOT NULL,
        "sent_at" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
        CONSTRAINT "PK_engagement_sends" PRIMARY KEY ("id")
      )
    `);
    await queryRunner.query(
      `CREATE UNIQUE INDEX "UQ_engagement_sends_key" ON "engagement_sends" ("user_id", "rule", "anchor_at", "step")`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE "engagement_sends"`);
  }
}
