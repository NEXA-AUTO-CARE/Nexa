import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { MessageTemplateService } from '../notifications/message-template.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  VoucherActivatedEvent,
  VoucherLowBalanceEvent,
  VoucherWashCompletedEvent,
} from './events/voucher.events';
import {
  DEFAULT_VOUCHER_TEMPLATES,
  VOUCHER_NOTIFICATION_TEMPLATES_KEY,
} from './templates/voucher.templates';

@Injectable()
export class VouchersListener {
  private readonly logger = new Logger(VouchersListener.name);

  constructor(
    private readonly notifications: NotificationsService,
    private readonly templateService: MessageTemplateService,
  ) {}

  @OnEvent(VoucherActivatedEvent.EVENT_NAME)
  async handleActivated(event: VoucherActivatedEvent): Promise<void> {
    const { voucher, customer, creditsAdded } = event;
    const overrides = await this.templateService.loadOverrides(
      VOUCHER_NOTIFICATION_TEMPLATES_KEY,
    );
    const tpl = this.templateService.resolveTemplate(
      'voucher_activated',
      DEFAULT_VOUCHER_TEMPLATES,
      overrides,
    );
    const expiresLabel = voucher.expiresAt
      ? voucher.expiresAt.toLocaleDateString('en-GB', {
          day: 'numeric',
          month: 'short',
          year: 'numeric',
          timeZone: 'Europe/London',
        })
      : '9 months';

    const ctx = {
      customerName: customer.displayName,
      voucherCode: voucher.code,
      creditsAdded: String(creditsAdded),
      expiresAt: expiresLabel,
    };

    const { subject, html } = this.templateService.buildEmail(tpl, ctx);
    const smsText = this.templateService.buildSms(tpl, ctx);

    this.logger.log(
      `[EVENT] voucher.activated → notifying ${customer.displayName} (${voucher.code})`,
    );
    await this.notifications.notify(
      customer,
      { subject, html, smsText },
      {
        eventType: 'voucher_activated',
        metadata: { voucherId: voucher.voucherId, code: voucher.code },
      },
    );
  }

  @OnEvent(VoucherWashCompletedEvent.EVENT_NAME)
  async handleWashCompleted(event: VoucherWashCompletedEvent): Promise<void> {
    const { customer, bookingReference, creditsRemaining } = event;
    const overrides = await this.templateService.loadOverrides(
      VOUCHER_NOTIFICATION_TEMPLATES_KEY,
    );
    const tpl = this.templateService.resolveTemplate(
      'after_wash_credits_remaining',
      DEFAULT_VOUCHER_TEMPLATES,
      overrides,
    );

    const ctx = {
      customerName: customer.displayName,
      bookingRef: bookingReference,
      creditsRemaining: String(creditsRemaining),
    };

    const { subject, html } = this.templateService.buildEmail(tpl, ctx);
    const smsText = this.templateService.buildSms(tpl, ctx);

    await this.notifications.notify(
      customer,
      { subject, html, smsText },
      {
        eventType: 'after_wash_credits_remaining',
        metadata: { bookingReference, creditsRemaining },
      },
    );
  }

  @OnEvent(VoucherLowBalanceEvent.EVENT_NAME)
  async handleLowBalance(event: VoucherLowBalanceEvent): Promise<void> {
    const { customer, creditsRemaining } = event;
    const overrides = await this.templateService.loadOverrides(
      VOUCHER_NOTIFICATION_TEMPLATES_KEY,
    );
    const tpl = this.templateService.resolveTemplate(
      'low_credits_reminder',
      DEFAULT_VOUCHER_TEMPLATES,
      overrides,
    );

    const ctx = {
      customerName: customer.displayName,
      creditsRemaining: String(creditsRemaining),
    };

    const { subject, html } = this.templateService.buildEmail(tpl, ctx);
    const smsText = this.templateService.buildSms(tpl, ctx);

    await this.notifications.notify(
      customer,
      { subject, html, smsText },
      {
        eventType: 'low_credits_reminder',
        metadata: { creditsRemaining },
      },
    );
  }
}
