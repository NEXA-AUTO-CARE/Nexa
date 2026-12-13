import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddVendorCompletionConfirmation1785000000000 implements MigrationInterface {
  name = 'AddVendorCompletionConfirmation1785000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "bookings"
      ADD COLUMN IF NOT EXISTS "vendor_confirmed_at" TIMESTAMPTZ,
      ADD COLUMN IF NOT EXISTS "vendor_confirmed_by" UUID,
      ADD COLUMN IF NOT EXISTS "vendor_completion_notes" TEXT
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "bookings"
      DROP COLUMN IF EXISTS "vendor_completion_notes",
      DROP COLUMN IF EXISTS "vendor_confirmed_by",
      DROP COLUMN IF EXISTS "vendor_confirmed_at"
    `);
  }
}
