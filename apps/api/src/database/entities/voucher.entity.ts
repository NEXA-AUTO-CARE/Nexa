import { VoucherStatus } from '@nexa/shared';
import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryColumn,
} from 'typeorm';
import { AuditEntity } from './audit.entity';
import { CreditLedgerEntry } from './credit-ledger-entry.entity';
import { Partner } from './partner.entity';
import { User } from './user.entity';
import { VoucherBatch } from './voucher-batch.entity';

@Entity('vouchers')
export class Voucher extends AuditEntity {
  @PrimaryColumn({
    type: 'uuid',
    name: 'voucher_id',
    default: () => 'uuidv7()',
  })
  voucherId: string;

  @Index('uq_vouchers_code', { unique: true })
  @Column({ type: 'varchar', length: 32, unique: true })
  code: string;

  @Index('idx_vouchers_batch_id')
  @Column({ type: 'uuid', name: 'batch_id' })
  batchId: string;

  @ManyToOne(() => VoucherBatch, (b) => b.vouchers, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'batch_id' })
  batch: VoucherBatch;

  @Index('idx_vouchers_partner_id')
  @Column({ type: 'uuid', name: 'partner_id' })
  partnerId: string;

  @ManyToOne(() => Partner, (p) => p.vouchers, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'partner_id' })
  partner: Partner;

  @Column({ type: 'varchar', length: 40, name: 'size_tier' })
  sizeTier: string;

  @Column({ type: 'int', default: 6, name: 'credits_total' })
  creditsTotal: number;

  @Index('idx_vouchers_status')
  @Column({
    type: 'varchar',
    length: 30,
    default: VoucherStatus.ISSUED,
  })
  status: VoucherStatus;

  @Index('idx_vouchers_activated_by')
  @Column({ type: 'uuid', nullable: true, name: 'activated_by_user_id' })
  activatedByUserId: string | null;

  @ManyToOne(() => User, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'activated_by_user_id' })
  activatedBy: User | null;

  @Column({ type: 'timestamptz', nullable: true, name: 'activated_at' })
  activatedAt: Date | null;

  @Index('idx_vouchers_expires_at')
  @Column({ type: 'timestamptz', nullable: true, name: 'expires_at' })
  expiresAt: Date | null;

  @Column({ type: 'uuid', nullable: true, name: 'replaced_by_voucher_id' })
  replacedByVoucherId: string | null;

  @Column({ type: 'text', nullable: true, name: 'deactivated_reason' })
  deactivatedReason: string | null;

  @Column({
    type: 'timestamptz',
    nullable: true,
    name: 'no_booking_reminder_sent_at',
  })
  noBookingReminderSentAt: Date | null;

  @Column({
    type: 'timestamptz',
    nullable: true,
    name: 'expiry_reminder_1_sent_at',
  })
  expiryReminder1SentAt: Date | null;

  @Column({
    type: 'timestamptz',
    nullable: true,
    name: 'expiry_reminder_2_sent_at',
  })
  expiryReminder2SentAt: Date | null;

  @OneToMany(() => CreditLedgerEntry, (e) => e.voucher)
  ledgerEntries: CreditLedgerEntry[];
}
