import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import {
  BookingPaymentMethod,
  BookingStatus,
  CreditLedgerEvent,
  PaymentStatus,
  VoucherStatus,
} from '@nexa/shared';
import { DataSource, LessThanOrEqual, Repository } from 'typeorm';
import {
  Booking,
  CreditLedgerEntry,
  NotificationLog,
  Voucher,
} from '../../database/entities';
import { MessageTemplateService } from '../notifications/message-template.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  DEFAULT_VOUCHER_TEMPLATES,
  VOUCHER_NOTIFICATION_TEMPLATES_KEY,
} from './templates/voucher.templates';
import { VouchersService } from './vouchers.service';

@Injectable()
export class VouchersSchedulerService {
  private readonly logger = new Logger(VouchersSchedulerService.name);

  constructor(
    @InjectRepository(Voucher)
    private readonly voucherRepo: Repository<Voucher>,
    @InjectRepository(CreditLedgerEntry)
    private readonly ledgerRepo: Repository<CreditLedgerEntry>,
    @InjectRepository(Booking)
    private readonly bookingRepo: Repository<Booking>,
    @InjectRepository(NotificationLog)
    private readonly notificationLogRepo: Repository<NotificationLog>,
    private readonly dataSource: DataSource,
    private readonly vouchersService: VouchersService,
    private readonly notifications: NotificationsService,
    private readonly templateService: MessageTemplateService,
  ) {}

  @Cron(CronExpression.EVERY_HOUR)
  async runHourlySweep(): Promise<void> {
    await this.expireOverdueVouchers();
    await this.sendNoBookingAfterActivationReminders();
    await this.sendPreExpiryReminders();
    await this.sendDayBeforeWashReminders();
  }

  async expireOverdueVouchers(): Promise<number> {
    const now = new Date();
    const expiredCandidates = await this.voucherRepo.find({
      where: {
        status: VoucherStatus.ACTIVATED,
        expiresAt: LessThanOrEqual(now),
      },
    });

    let count = 0;
    for (const v of expiredCandidates) {
      await this.dataSource.transaction(async (manager) => {
        const locked = await manager.findOne(Voucher, {
          where: { voucherId: v.voucherId },
          lock: { mode: 'pessimistic_write' },
        });
        if (!locked || locked.status !== VoucherStatus.ACTIVATED) return;

        const entries = await manager.find(CreditLedgerEntry, {
          where: { voucherId: locked.voucherId },
        });
        const remaining = Math.max(
          0,
          entries.reduce((sum, e) => sum + e.amount, 0),
        );

        locked.status = VoucherStatus.EXPIRED;
        await manager.save(Voucher, locked);

        if (remaining > 0 && locked.activatedByUserId) {
          await manager.save(
            CreditLedgerEntry,
            manager.create(CreditLedgerEntry, {
              voucherId: locked.voucherId,
              userId: locked.activatedByUserId,
              event: CreditLedgerEvent.EXPIRED,
              amount: -remaining,
              reason: 'Voucher expired after 9 months',
            }),
          );
        }
        count += 1;
      });
    }

    if (count > 0) {
      this.logger.log(`Expired ${count} overdue NEXA Care voucher(s)`);
    }
    return count;
  }

  async sendNoBookingAfterActivationReminders(): Promise<void> {
    const settings = await this.vouchersService.getVoucherSettings();
    const now = new Date();
    const thresholdDate = new Date(
      now.getTime() - settings.noBookingReminderDays * 86400_000,
    );

    const candidates = await this.voucherRepo
      .createQueryBuilder('v')
      .leftJoinAndSelect('v.activatedBy', 'cust')
      .where('v.status = :status', { status: VoucherStatus.ACTIVATED })
      .andWhere('v.noBookingReminderSentAt IS NULL')
      .andWhere('v.activatedAt <= :threshold', { threshold: thresholdDate })
      .andWhere('(v.expiresAt IS NULL OR v.expiresAt > :now)', { now })
      .getMany();

    if (candidates.length === 0) return;

    const overrides = await this.templateService.loadOverrides(
      VOUCHER_NOTIFICATION_TEMPLATES_KEY,
    );
    const tpl = this.templateService.resolveTemplate(
      'no_booking_after_activation',
      DEFAULT_VOUCHER_TEMPLATES,
      overrides,
    );

    for (const v of candidates) {
      if (!v.activatedBy || !v.activatedAt) continue;
      const bookingsCount = await this.bookingRepo
        .createQueryBuilder('b')
        .where('b.userId = :userId', { userId: v.activatedBy.userId })
        .andWhere('b.createdOn >= :activatedAt', { activatedAt: v.activatedAt })
        .getCount();

      if (bookingsCount > 0) {
        v.noBookingReminderSentAt = now;
        await this.voucherRepo.save(v);
        continue;
      }

      const entries = await this.ledgerRepo.find({
        where: { voucherId: v.voucherId },
      });
      const remaining = Math.max(
        0,
        entries.reduce((sum, e) => sum + e.amount, 0),
      );
      if (remaining <= 0) continue;

      const ctx = {
        customerName: v.activatedBy.displayName,
        creditsRemaining: String(remaining),
        expiresAt: v.expiresAt
          ? v.expiresAt.toLocaleDateString('en-GB', {
              day: 'numeric',
              month: 'short',
              year: 'numeric',
            })
          : '9 months from activation',
      };

      const { subject, html } = this.templateService.buildEmail(tpl, ctx);
      const smsText = this.templateService.buildSms(tpl, ctx);
      await this.notifications.notify(
        v.activatedBy,
        { subject, html, smsText },
        {
          eventType: 'no_booking_after_activation',
          metadata: { voucherId: v.voucherId },
        },
      );

      v.noBookingReminderSentAt = now;
      await this.voucherRepo.save(v);
    }
  }

  async sendPreExpiryReminders(): Promise<void> {
    const settings = await this.vouchersService.getVoucherSettings();
    const now = new Date();
    const horizon1 = new Date(
      now.getTime() + settings.expiryReminder1Days * 86400_000,
    );
    const horizon2 = new Date(
      now.getTime() + settings.expiryReminder2Days * 86400_000,
    );

    const activeVouchers = await this.voucherRepo
      .createQueryBuilder('v')
      .leftJoinAndSelect('v.activatedBy', 'cust')
      .where('v.status = :status', { status: VoucherStatus.ACTIVATED })
      .andWhere('v.expiresAt > :now', { now })
      .andWhere('v.expiresAt <= :horizon1', { horizon1 })
      .getMany();

    if (activeVouchers.length === 0) return;

    const overrides = await this.templateService.loadOverrides(
      VOUCHER_NOTIFICATION_TEMPLATES_KEY,
    );
    const tpl = this.templateService.resolveTemplate(
      'expiry_reminder',
      DEFAULT_VOUCHER_TEMPLATES,
      overrides,
    );

    for (const v of activeVouchers) {
      if (!v.activatedBy || !v.expiresAt) continue;

      const needsReminder2 =
        v.expiresAt <= horizon2 && !v.expiryReminder2SentAt;
      const needsReminder1 =
        v.expiresAt <= horizon1 && !v.expiryReminder1SentAt;
      if (!needsReminder1 && !needsReminder2) continue;

      const entries = await this.ledgerRepo.find({
        where: { voucherId: v.voucherId },
      });
      const remaining = Math.max(
        0,
        entries.reduce((sum, e) => sum + e.amount, 0),
      );
      if (remaining <= 0) continue;

      const daysRemaining = Math.max(
        1,
        Math.ceil((v.expiresAt.getTime() - now.getTime()) / 86400_000),
      );

      const ctx = {
        customerName: v.activatedBy.displayName,
        voucherCode: v.code,
        creditsRemaining: String(remaining),
        daysRemaining: String(daysRemaining),
        expiresAt: v.expiresAt.toLocaleDateString('en-GB', {
          day: 'numeric',
          month: 'short',
          year: 'numeric',
        }),
      };

      const { subject, html } = this.templateService.buildEmail(tpl, ctx);
      const smsText = this.templateService.buildSms(tpl, ctx);

      await this.notifications.notify(
        v.activatedBy,
        { subject, html, smsText },
        {
          eventType: needsReminder2 ? 'expiry_reminder_2' : 'expiry_reminder_1',
          metadata: { voucherId: v.voucherId, daysRemaining },
        },
      );

      if (needsReminder2) {
        v.expiryReminder2SentAt = now;
        if (!v.expiryReminder1SentAt) v.expiryReminder1SentAt = now;
      } else {
        v.expiryReminder1SentAt = now;
      }
      await this.voucherRepo.save(v);
    }
  }

  async sendDayBeforeWashReminders(): Promise<void> {
    const now = new Date();
    const startWindow = new Date(now.getTime() + 20 * 3600_000);
    const endWindow = new Date(now.getTime() + 28 * 3600_000);

    const upcoming = await this.bookingRepo
      .createQueryBuilder('b')
      .leftJoinAndSelect('b.customer', 'cust')
      .leftJoinAndSelect('b.vehicle', 'veh')
      .where('b.status IN (:...statuses)', {
        statuses: [
          BookingStatus.BOOKED,
          BookingStatus.ASSIGNED,
          BookingStatus.ACCEPTED,
        ],
      })
      .andWhere('b.paymentStatus = :paid', { paid: PaymentStatus.CAPTURED })
      .andWhere('b.bookingTime >= :start AND b.bookingTime <= :end', {
        start: startWindow,
        end: endWindow,
      })
      .getMany();

    if (upcoming.length === 0) return;

    const overrides = await this.templateService.loadOverrides(
      VOUCHER_NOTIFICATION_TEMPLATES_KEY,
    );
    const tpl = this.templateService.resolveTemplate(
      'day_before_wash_reminder',
      DEFAULT_VOUCHER_TEMPLATES,
      overrides,
    );

    for (const b of upcoming) {
      if (!b.customer) continue;
      const alreadySent = await this.notificationLogRepo
        .createQueryBuilder('nl')
        .where('nl.eventType = :evt', { evt: 'day_before_wash_reminder' })
        .andWhere("nl.metadata->>'bookingId' = :bookingId", {
          bookingId: b.bookingId,
        })
        .getCount();
      if (alreadySent > 0) continue;

      const paymentSummary =
        b.paymentMethod === BookingPaymentMethod.CREDIT
          ? '1 NEXA Care Credit'
          : b.paymentMethod === BookingPaymentMethod.SPLIT
            ? `1 NEXA Care Credit + £${parseFloat(b.cardAmount || '0').toFixed(2)} by card`
            : `£${parseFloat(b.price || '0').toFixed(2)} by card`;

      const ctx = {
        customerName: b.customer.displayName,
        bookingRef: b.bookingReference,
        vehicleSummary: b.vehicle
          ? `${b.vehicle.make} ${b.vehicle.model} (${b.vehicle.registrationNumber})`
          : 'Your vehicle',
        bookingTime: b.bookingTime.toLocaleString('en-GB', {
          weekday: 'short',
          day: 'numeric',
          month: 'short',
          hour: '2-digit',
          minute: '2-digit',
          timeZone: 'Europe/London',
        }),
        paymentSummary,
      };

      const { subject, html } = this.templateService.buildEmail(tpl, ctx);
      const smsText = this.templateService.buildSms(tpl, ctx);

      await this.notifications.notify(
        b.customer,
        { subject, html, smsText },
        {
          eventType: 'day_before_wash_reminder',
          metadata: { bookingId: b.bookingId, paymentMethod: b.paymentMethod },
        },
      );
    }
  }
}
