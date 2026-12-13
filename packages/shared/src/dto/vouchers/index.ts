import type {
  BookingPaymentMethod,
  CreditLedgerEvent,
  PartnerType,
  VoucherStatus,
} from '../../enums/voucher.enum.js';

/** Unambiguous alphabet excluding look-alike characters (0/O, 1/I/L). */
export const VOUCHER_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

export const VOUCHER_DEFAULT_CREDITS = 6;
export const VOUCHER_EXPIRY_MONTHS = 9;
export const VOUCHER_MAX_VEHICLES_PER_ACCOUNT = 3;
export const VOUCHER_MAX_VEHICLES_PER_VISIT = 2;
export const VOUCHER_DEFAULT_PACE_DAYS = 28;
export const VOUCHER_DEFAULT_CANCEL_CUTOFF_HOURS = 24;
export const VOUCHER_SETTINGS_KEY = 'voucher_settings';

export interface VoucherSettingsConfig {
  paceLimitDays: number;
  cancelCutoffHours: number;
  noBookingReminderDays: number;
  expiryReminder1Days: number;
  expiryReminder2Days: number;
  expiryThresholdReportDays: number;
  maxVehiclesPerAccount: number;
  maxVehiclesPerVisit: number;
  slotMinutesPerVehicle: number;
}

export const DEFAULT_VOUCHER_SETTINGS: VoucherSettingsConfig = {
  paceLimitDays: VOUCHER_DEFAULT_PACE_DAYS,
  cancelCutoffHours: VOUCHER_DEFAULT_CANCEL_CUTOFF_HOURS,
  noBookingReminderDays: 7,
  expiryReminder1Days: 30,
  expiryReminder2Days: 7,
  expiryThresholdReportDays: 30,
  maxVehiclesPerAccount: VOUCHER_MAX_VEHICLES_PER_ACCOUNT,
  maxVehiclesPerVisit: VOUCHER_MAX_VEHICLES_PER_VISIT,
  slotMinutesPerVehicle: 60,
};

export interface CreatePartnerDto {
  name: string;
  partnerType: PartnerType;
  contactName?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  notes?: string | null;
}

export interface UpdatePartnerDto {
  name?: string;
  partnerType?: PartnerType;
  contactName?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  isActive?: boolean;
  notes?: string | null;
}

export interface PartnerResponse {
  partnerId: string;
  name: string;
  partnerType: PartnerType;
  contactName: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  isActive: boolean;
  notes: string | null;
  createdAt: string;
  vouchersIssued?: number;
  vouchersActivated?: number;
}

export interface CreateVoucherBatchDto {
  partnerId: string;
  sizeTier: string; // 'small_car' | 'family_car' | 'large_suv_van'
  quantity: number;
  creditsPerVoucher?: number;
  notes?: string | null;
}

export interface VoucherBatchResponse {
  batchId: string;
  batchCode: string;
  partnerId: string;
  partnerName: string;
  sizeTier: string;
  quantity: number;
  creditsPerVoucher: number;
  notes: string | null;
  createdAt: string;
  activatedCount?: number;
}

export interface VoucherResponse {
  voucherId: string;
  code: string;
  batchId: string;
  batchCode?: string;
  partnerId: string;
  partnerName?: string;
  sizeTier: string;
  creditsTotal: number;
  creditsRemaining: number;
  creditsReserved: number;
  creditsUsed: number;
  status: VoucherStatus;
  activatedByUserId: string | null;
  activatedByName?: string | null;
  activatedByEmail?: string | null;
  activatedAt: string | null;
  expiresAt: string | null;
  replacedByVoucherId: string | null;
  deactivatedReason: string | null;
  createdAt: string;
}

export interface CreditLedgerEntryResponse {
  entryId: string;
  voucherId: string;
  voucherCode?: string;
  userId: string;
  bookingId: string | null;
  bookingReference?: string | null;
  vehicleId: string | null;
  vehicleSummary?: string | null;
  event: CreditLedgerEvent;
  amount: number;
  reason: string | null;
  actorId: string | null;
  createdAt: string;
}

export interface RedeemVoucherDto {
  code: string;
  partnerConsent: boolean;
}

export interface RedeemVoucherResponse {
  voucher: VoucherResponse;
  creditsAdded: number;
  totalAvailableCredits: number;
  expiresAt: string;
}

export interface VehiclePaceEligibility {
  vehicleId: string;
  eligible: boolean;
  lastCreditWashAt: string | null;
  nextEligibleAt: string | null;
  blockingReason: string | null;
}

export interface CustomerCreditSummaryResponse {
  totalAvailableCredits: number;
  totalReservedCredits: number;
  earliestExpiry: string | null;
  vouchers: VoucherResponse[];
  vehicleEligibility: VehiclePaceEligibility[];
  paceLimitDays: number;
  maxVehiclesPerAccount: number;
  maxVehiclesPerVisit: number;
}

export interface BookingCheckoutPreviewDto {
  vehicleIds: string[];
  addonIdsByVehicle?: Record<string, string[]>;
  bookingTime: string;
}

export interface BookingCheckoutPreviewVehicleItem {
  vehicleId: string;
  vehicleSummary: string;
  vehicleType: string;
  isStandardTier: boolean;
  baseWashPrice: number;
  addonsTotal: number;
  creditApplicable: boolean;
  creditReasonBlocked: string | null;
  voucherId: string | null;
  voucherSizeTier: string | null;
  tierDifferenceAmount: number;
  cardAmountIfCredit: number;
  cardAmountIfCardOnly: number;
  requiresCustomInvoice: boolean;
}

export interface BookingCheckoutPreviewResponse {
  hasValidCredits: boolean;
  totalAvailableCredits: number;
  earliestExpiry: string | null;
  recommendedPaymentMethod: BookingPaymentMethod;
  maxVehiclesPerVisit: number;
  exceedsVisitVehicleLimit: boolean;
  requiresCustomInvoice: boolean;
  vehicles: BookingCheckoutPreviewVehicleItem[];
  totalCardIfCredit: number;
  totalCardIfCardOnly: number;
  bookingFeeIfCardOnly: number;
  creditsRequired: number;
}

export interface AdminAdjustCreditsDto {
  amount: number;
  reason: string;
}

export interface AdminExtendExpiryDto {
  expiresAt: string;
  reason: string;
}

export interface AdminDeactivateVoucherDto {
  reason: string;
}

export interface AdminReplaceVoucherDto {
  reason: string;
}

export interface PartnerUsageConsentedCustomer {
  userId: string;
  customerName: string;
  voucherCode: string;
  sizeTier: string;
  activatedAt: string;
  expiresAt: string | null;
  washesCompleted: number;
  creditsRemaining: number;
  consentAt: string | null;
}

export interface PartnerExpiringVoucherRow {
  voucherId: string;
  code: string;
  sizeTier: string;
  creditsRemaining: number;
  expiresAt: string;
  daysUntilExpiry: number;
  customerName: string | null;
  hasPartnerConsent: boolean;
}

export interface PartnerUsageReportResponse {
  partner: PartnerResponse;
  month: string; // YYYY-MM
  summary: {
    vouchersIssuedInMonth: number;
    vouchersIssuedTotal: number;
    vouchersActivatedInMonth: number;
    vouchersActivatedTotal: number;
    washesCompletedInMonth: number;
    washesCompletedTotal: number;
    creditsRemainingTotal: number;
    vouchersCloseToExpiry: number;
    consentedCustomersCount: number;
  };
  consentedCustomers: PartnerUsageConsentedCustomer[];
  expiringVouchers: PartnerExpiringVoucherRow[];
}
