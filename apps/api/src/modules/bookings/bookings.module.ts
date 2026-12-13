import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import {
  Booking,
  Payment,
  Vehicle,
  ServiceAddon,
  Review,
} from '../../database/entities';
import { NotificationsModule } from '../notifications/notifications.module';
import { PromotionsModule } from '../promotions/promotions.module';
import { SettingsModule } from '../settings/settings.module';
import { VouchersModule } from '../vouchers/vouchers.module';
import { BookingsController } from './bookings.controller';
import { BookingsListener } from './bookings.listener';
import { BookingsService } from './bookings.service';
import { VendorBookingsController } from './vendor-bookings.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([Booking, Payment, Vehicle, ServiceAddon, Review]),
    NotificationsModule,
    PromotionsModule,
    SettingsModule,
    VouchersModule,
  ],
  providers: [BookingsService, BookingsListener],
  controllers: [BookingsController, VendorBookingsController],
  exports: [BookingsService],
})
export class BookingsModule {}
