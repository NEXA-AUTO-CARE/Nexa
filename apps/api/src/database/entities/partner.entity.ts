import { PartnerType } from '@nexa/shared';
import { Column, Entity, OneToMany, PrimaryColumn } from 'typeorm';
import { AuditEntity } from './audit.entity';
import { VoucherBatch } from './voucher-batch.entity';
import { Voucher } from './voucher.entity';

@Entity('partners')
export class Partner extends AuditEntity {
  @PrimaryColumn({
    type: 'uuid',
    name: 'partner_id',
    default: () => 'uuidv7()',
  })
  partnerId: string;

  @Column({ type: 'varchar', length: 160 })
  name: string;

  @Column({
    type: 'varchar',
    length: 40,
    default: PartnerType.DEALER,
    name: 'partner_type',
  })
  partnerType: PartnerType;

  @Column({
    type: 'varchar',
    length: 120,
    nullable: true,
    name: 'contact_name',
  })
  contactName: string | null;

  @Column({
    type: 'varchar',
    length: 255,
    nullable: true,
    name: 'contact_email',
  })
  contactEmail: string | null;

  @Column({
    type: 'varchar',
    length: 30,
    nullable: true,
    name: 'contact_phone',
  })
  contactPhone: string | null;

  @Column({ type: 'boolean', default: true, name: 'is_active' })
  isActive: boolean;

  @Column({ type: 'text', nullable: true })
  notes: string | null;

  @OneToMany(() => VoucherBatch, (b) => b.partner)
  batches: VoucherBatch[];

  @OneToMany(() => Voucher, (v) => v.partner)
  vouchers: Voucher[];
}
