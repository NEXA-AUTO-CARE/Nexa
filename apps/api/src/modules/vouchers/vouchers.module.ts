import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  Booking,
  CreditLedgerEntry,
  NotificationLog,
  Partner,
  ServiceAddon,
  User,
  Vehicle,
  Voucher,
  VoucherBatch,
} from '../../database/entities';
import { NotificationsModule } from '../notifications/notifications.module';
import { SettingsModule } from '../settings/settings.module';
import { AdminVouchersController } from './admin-vouchers.controller';
import { VouchersSchedulerService } from './vouchers-scheduler.service';
import { VouchersController } from './vouchers.controller';
import { VouchersListener } from './vouchers.listener';
import { VouchersService } from './vouchers.service';

@Module({
  imports: [
    TypeOrmModule.forFeature([
      Partner,
      VoucherBatch,
      Voucher,
      CreditLedgerEntry,
      User,
      Vehicle,
      Booking,
      ServiceAddon,
      NotificationLog,
    ]),
    SettingsModule,
    NotificationsModule,
  ],
  controllers: [VouchersController, AdminVouchersController],
  providers: [VouchersService, VouchersListener, VouchersSchedulerService],
  exports: [VouchersService],
})
export class VouchersModule {}
