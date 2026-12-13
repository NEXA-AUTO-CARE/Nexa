export const VoucherStatus = {
  ISSUED: 'issued',
  ACTIVATED: 'activated',
  EXPIRED: 'expired',
  DEACTIVATED: 'deactivated',
  REPLACED: 'replaced',
} as const;
export type VoucherStatus = (typeof VoucherStatus)[keyof typeof VoucherStatus];

export const CreditLedgerEvent = {
  GRANTED: 'granted',
  RESERVED: 'reserved',
  USED: 'used',
  RELEASED: 'released',
  EXPIRED: 'expired',
  ADMIN_ADJUSTED: 'admin_adjusted',
} as const;
export type CreditLedgerEvent =
  (typeof CreditLedgerEvent)[keyof typeof CreditLedgerEvent];

export const BookingPaymentMethod = {
  CARD: 'card',
  CREDIT: 'credit',
  SPLIT: 'split',
} as const;
export type BookingPaymentMethod =
  (typeof BookingPaymentMethod)[keyof typeof BookingPaymentMethod];

export const PartnerType = {
  DEALER: 'dealer',
  BUILDER: 'builder',
  OFFICE: 'office',
  GROUP: 'group',
  AGENT: 'agent',
  OTHER: 'other',
} as const;
export type PartnerType = (typeof PartnerType)[keyof typeof PartnerType];
