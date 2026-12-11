import { CreditLedgerEvent } from '@nexa/shared';
import {
  Column,
  CreateDateColumn,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryColumn,
} from 'typeorm';
import { Booking } from './booking.entity';
import { User } from './user.entity';
import { Vehicle } from './vehicle.entity';
import { Voucher } from './voucher.entity';

/**
 * Append-only immutable credit ledger.
 * Account/voucher balance is the sum of `amount` across entries.
 */
@Entity('credit_ledger_entries')
export class CreditLedgerEntry {
  @PrimaryColumn({
    type: 'uuid',
    name: 'entry_id',
    default: () => 'uuidv7()',
  })
  entryId: string;

  @Index('idx_credit_ledger_voucher')
  @Column({ type: 'uuid', name: 'voucher_id' })
  voucherId: string;

  @ManyToOne(() => Voucher, (v) => v.ledgerEntries, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'voucher_id' })
  voucher: Voucher;

  @Index('idx_credit_ledger_user')
  @Column({ type: 'uuid', name: 'user_id' })
  userId: string;

  @ManyToOne(() => User, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'user_id' })
  user: User;

  @Index('idx_credit_ledger_booking')
  @Column({ type: 'uuid', nullable: true, name: 'booking_id' })
  bookingId: string | null;

  @ManyToOne(() => Booking, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'booking_id' })
  booking: Booking | null;

  @Index('idx_credit_ledger_vehicle')
  @Column({ type: 'uuid', nullable: true, name: 'vehicle_id' })
  vehicleId: string | null;

  @ManyToOne(() => Vehicle, { onDelete: 'SET NULL', nullable: true })
  @JoinColumn({ name: 'vehicle_id' })
  vehicle: Vehicle | null;

  @Index('idx_credit_ledger_event')
  @Column({ type: 'varchar', length: 30 })
  event: CreditLedgerEvent;

  @Column({ type: 'int' })
  amount: number;

  @Column({ type: 'text', nullable: true })
  reason: string | null;

  @Column({ type: 'uuid', nullable: true, name: 'actor_id' })
  actorId: string | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_on' })
  createdOn: Date;
}
