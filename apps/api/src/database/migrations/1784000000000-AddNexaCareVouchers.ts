import { MigrationInterface, QueryRunner } from 'typeorm';

export class AddNexaCareVouchers1784000000000 implements MigrationInterface {
  name = 'AddNexaCareVouchers1784000000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE "partners" (
        "partner_id"     uuid         NOT NULL DEFAULT uuidv7(),
        "name"           varchar(160) NOT NULL,
        "partner_type"   varchar(40)  NOT NULL DEFAULT 'dealer',
        "contact_name"   varchar(120),
        "contact_email"  varchar(255),
        "contact_phone"  varchar(30),
        "is_active"      boolean      NOT NULL DEFAULT true,
        "notes"          text,
        "created_on"     timestamptz  NOT NULL DEFAULT now(),
        "created_by"     varchar(255),
        "updated_on"     timestamptz,
        "updated_by"     varchar(255),
        "approved_on"    timestamptz,
        "approved_by"    varchar(255),
        CONSTRAINT "PK_partners" PRIMARY KEY ("partner_id")
      )
    `);

    await queryRunner.query(`
      CREATE TABLE "voucher_batches" (
        "batch_id"            uuid         NOT NULL DEFAULT uuidv7(),
        "batch_code"          varchar(40)  NOT NULL,
        "partner_id"          uuid         NOT NULL,
        "size_tier"           varchar(40)  NOT NULL,
        "quantity"            integer      NOT NULL,
        "credits_per_voucher" integer      NOT NULL DEFAULT 6,
        "notes"               text,
        "created_on"          timestamptz  NOT NULL DEFAULT now(),
        "created_by"          varchar(255),
        "updated_on"          timestamptz,
        "updated_by"          varchar(255),
        "approved_on"         timestamptz,
        "approved_by"         varchar(255),
        CONSTRAINT "PK_voucher_batches" PRIMARY KEY ("batch_id"),
        CONSTRAINT "UQ_voucher_batches_code" UNIQUE ("batch_code"),
        CONSTRAINT "FK_voucher_batches_partner" FOREIGN KEY ("partner_id")
          REFERENCES "partners"("partner_id") ON DELETE RESTRICT ON UPDATE NO ACTION
      )
    `);

    await queryRunner.query(`
      CREATE TABLE "vouchers" (
        "voucher_id"                  uuid         NOT NULL DEFAULT uuidv7(),
        "code"                        varchar(32)  NOT NULL,
        "batch_id"                    uuid         NOT NULL,
        "partner_id"                  uuid         NOT NULL,
        "size_tier"                   varchar(40)  NOT NULL,
        "credits_total"               integer      NOT NULL DEFAULT 6,
        "status"                      varchar(30)  NOT NULL DEFAULT 'issued',
        "activated_by_user_id"        uuid,
        "activated_at"                timestamptz,
        "expires_at"                  timestamptz,
        "replaced_by_voucher_id"      uuid,
        "deactivated_reason"          text,
        "no_booking_reminder_sent_at" timestamptz,
        "expiry_reminder_1_sent_at"   timestamptz,
        "expiry_reminder_2_sent_at"   timestamptz,
        "created_on"                  timestamptz  NOT NULL DEFAULT now(),
        "created_by"                  varchar(255),
        "updated_on"                  timestamptz,
        "updated_by"                  varchar(255),
        "approved_on"                 timestamptz,
        "approved_by"                 varchar(255),
        CONSTRAINT "PK_vouchers" PRIMARY KEY ("voucher_id"),
        CONSTRAINT "uq_vouchers_code" UNIQUE ("code"),
        CONSTRAINT "FK_vouchers_batch" FOREIGN KEY ("batch_id")
          REFERENCES "voucher_batches"("batch_id") ON DELETE CASCADE ON UPDATE NO ACTION,
        CONSTRAINT "FK_vouchers_partner" FOREIGN KEY ("partner_id")
          REFERENCES "partners"("partner_id") ON DELETE RESTRICT ON UPDATE NO ACTION,
        CONSTRAINT "FK_vouchers_activated_by" FOREIGN KEY ("activated_by_user_id")
          REFERENCES "users"("user_id") ON DELETE SET NULL ON UPDATE NO ACTION
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_vouchers_batch_id" ON "vouchers" ("batch_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_vouchers_partner_id" ON "vouchers" ("partner_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_vouchers_status" ON "vouchers" ("status")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_vouchers_activated_by" ON "vouchers" ("activated_by_user_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_vouchers_expires_at" ON "vouchers" ("expires_at")`,
    );

    await queryRunner.query(`
      CREATE TABLE "credit_ledger_entries" (
        "entry_id"   uuid        NOT NULL DEFAULT uuidv7(),
        "voucher_id" uuid        NOT NULL,
        "user_id"    uuid        NOT NULL,
        "booking_id" uuid,
        "vehicle_id" uuid,
        "event"      varchar(30) NOT NULL,
        "amount"     integer     NOT NULL,
        "reason"     text,
        "actor_id"   uuid,
        "created_on" timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT "PK_credit_ledger_entries" PRIMARY KEY ("entry_id"),
        CONSTRAINT "FK_credit_ledger_voucher" FOREIGN KEY ("voucher_id")
          REFERENCES "vouchers"("voucher_id") ON DELETE CASCADE ON UPDATE NO ACTION,
        CONSTRAINT "FK_credit_ledger_user" FOREIGN KEY ("user_id")
          REFERENCES "users"("user_id") ON DELETE CASCADE ON UPDATE NO ACTION,
        CONSTRAINT "FK_credit_ledger_booking" FOREIGN KEY ("booking_id")
          REFERENCES "bookings"("booking_id") ON DELETE SET NULL ON UPDATE NO ACTION,
        CONSTRAINT "FK_credit_ledger_vehicle" FOREIGN KEY ("vehicle_id")
          REFERENCES "vehicles"("vehicle_id") ON DELETE SET NULL ON UPDATE NO ACTION
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_credit_ledger_voucher" ON "credit_ledger_entries" ("voucher_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_credit_ledger_user" ON "credit_ledger_entries" ("user_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_credit_ledger_booking" ON "credit_ledger_entries" ("booking_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_credit_ledger_vehicle" ON "credit_ledger_entries" ("vehicle_id")`,
    );
    await queryRunner.query(
      `CREATE INDEX "idx_credit_ledger_event" ON "credit_ledger_entries" ("event")`,
    );

    await queryRunner.query(`
      ALTER TABLE "users"
        ADD COLUMN "partner_consent" boolean NOT NULL DEFAULT false,
        ADD COLUMN "partner_consent_at" timestamptz,
        ADD COLUMN "referred_partner_id" uuid
    `);

    await queryRunner.query(`
      ALTER TABLE "vehicles"
        ADD COLUMN "last_credit_wash_at" timestamptz
    `);

    await queryRunner.query(`
      ALTER TABLE "bookings"
        ADD COLUMN "visit_id" uuid,
        ADD COLUMN "visit_slot_minutes" integer,
        ADD COLUMN "payment_method" varchar(20) NOT NULL DEFAULT 'card',
        ADD COLUMN "credits_used" integer NOT NULL DEFAULT 0,
        ADD COLUMN "card_amount" decimal(10,2) NOT NULL DEFAULT '0.00',
        ADD COLUMN "voucher_credit_value" decimal(10,2) NOT NULL DEFAULT '0.00',
        ADD COLUMN "size_tier_difference_amount" decimal(10,2) NOT NULL DEFAULT '0.00',
        ADD COLUMN "voucher_id" uuid
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_bookings_visit_id" ON "bookings" ("visit_id")`,
    );

    await queryRunner.query(`
      ALTER TABLE "payments"
        ADD COLUMN "payment_method" varchar(20) NOT NULL DEFAULT 'card',
        ADD COLUMN "card_amount" decimal(10,2),
        ADD COLUMN "gross_wash_value" decimal(10,2)
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "payments"
        DROP COLUMN "gross_wash_value",
        DROP COLUMN "card_amount",
        DROP COLUMN "payment_method"
    `);

    await queryRunner.query(`DROP INDEX "idx_bookings_visit_id"`);
    await queryRunner.query(`
      ALTER TABLE "bookings"
        DROP COLUMN "voucher_id",
        DROP COLUMN "size_tier_difference_amount",
        DROP COLUMN "voucher_credit_value",
        DROP COLUMN "card_amount",
        DROP COLUMN "credits_used",
        DROP COLUMN "payment_method",
        DROP COLUMN "visit_slot_minutes",
        DROP COLUMN "visit_id"
    `);

    await queryRunner.query(`
      ALTER TABLE "vehicles"
        DROP COLUMN "last_credit_wash_at"
    `);

    await queryRunner.query(`
      ALTER TABLE "users"
        DROP COLUMN "referred_partner_id",
        DROP COLUMN "partner_consent_at",
        DROP COLUMN "partner_consent"
    `);

    await queryRunner.query(`DROP INDEX "idx_credit_ledger_event"`);
    await queryRunner.query(`DROP INDEX "idx_credit_ledger_vehicle"`);
    await queryRunner.query(`DROP INDEX "idx_credit_ledger_booking"`);
    await queryRunner.query(`DROP INDEX "idx_credit_ledger_user"`);
    await queryRunner.query(`DROP INDEX "idx_credit_ledger_voucher"`);
    await queryRunner.query(`DROP TABLE "credit_ledger_entries"`);

    await queryRunner.query(`DROP INDEX "idx_vouchers_expires_at"`);
    await queryRunner.query(`DROP INDEX "idx_vouchers_activated_by"`);
    await queryRunner.query(`DROP INDEX "idx_vouchers_status"`);
    await queryRunner.query(`DROP INDEX "idx_vouchers_partner_id"`);
    await queryRunner.query(`DROP INDEX "idx_vouchers_batch_id"`);
    await queryRunner.query(`DROP TABLE "vouchers"`);

    await queryRunner.query(`DROP TABLE "voucher_batches"`);
    await queryRunner.query(`DROP TABLE "partners"`);
  }
}
