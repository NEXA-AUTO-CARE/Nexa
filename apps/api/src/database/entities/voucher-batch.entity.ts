import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  OneToMany,
  PrimaryColumn,
} from 'typeorm';
import { AuditEntity } from './audit.entity';
import { Partner } from './partner.entity';
import { Voucher } from './voucher.entity';

@Entity('voucher_batches')
export class VoucherBatch extends AuditEntity {
  @PrimaryColumn({
    type: 'uuid',
    name: 'batch_id',
    default: () => 'uuidv7()',
  })
  batchId: string;

  @Column({
    type: 'varchar',
    length: 40,
    unique: true,
    name: 'batch_code',
  })
  batchCode: string;

  @Column({ type: 'uuid', name: 'partner_id' })
  partnerId: string;

  @ManyToOne(() => Partner, (p) => p.batches, { onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'partner_id' })
  partner: Partner;

  @Column({ type: 'varchar', length: 40, name: 'size_tier' })
  sizeTier: string;

  @Column({ type: 'int' })
  quantity: number;

  @Column({ type: 'int', default: 6, name: 'credits_per_voucher' })
  creditsPerVoucher: number;

  @Column({ type: 'text', nullable: true })
  notes: string | null;

  @OneToMany(() => Voucher, (v) => v.batch)
  vouchers: Voucher[];
}
