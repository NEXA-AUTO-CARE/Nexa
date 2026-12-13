import { User, Voucher } from '../../../database/entities';

export class VoucherActivatedEvent {
  static readonly EVENT_NAME = 'voucher.activated';
  constructor(
    public readonly voucher: Voucher,
    public readonly customer: User,
    public readonly creditsAdded: number,
  ) {}
}

export class VoucherLowBalanceEvent {
  static readonly EVENT_NAME = 'voucher.low_balance';
  constructor(
    public readonly customer: User,
    public readonly creditsRemaining: number,
  ) {}
}

export class VoucherWashCompletedEvent {
  static readonly EVENT_NAME = 'voucher.wash_completed';
  constructor(
    public readonly customer: User,
    public readonly bookingReference: string,
    public readonly creditsRemaining: number,
  ) {}
}
