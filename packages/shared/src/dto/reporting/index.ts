import type { BookingStatus } from '../../enums/booking-status.enum.js';
import type { PaymentStatus } from '../../enums/payment-status.enum.js';
import type { ServiceType } from '../../enums/service-type.enum.js';

export type ReportGroupBy = 'day' | 'week' | 'month';
export type ReportDateField = 'bookingTime' | 'createdOn';
export type ReportPromoFilter = 'all' | 'promo' | 'non_promo';
export type ReportCustomerTypeFilter = 'all' | 'individual' | 'corporate';

export const BOOKING_CSV_COLUMN_DEFINITIONS = [
  { key: 'bookingReference', label: 'Booking Reference' },
  { key: 'bookingId', label: 'Booking ID' },
  { key: 'createdAt', label: 'Booked On (UTC)' },
  { key: 'bookingTime', label: 'Service Date & Time (UTC)' },
  { key: 'status', label: 'Booking Status' },
  { key: 'paymentStatus', label: 'Payment Status' },
  { key: 'serviceType', label: 'Service Tier' },
  { key: 'vehicleCategory', label: 'Vehicle Category' },
  { key: 'vehicleType', label: 'Raw Vehicle Type' },
  { key: 'vehicleSummary', label: 'Vehicle' },
  { key: 'registrationNumber', label: 'Registration' },
  { key: 'customerName', label: 'Customer Name' },
  { key: 'customerSegment', label: 'Customer Type' },
  { key: 'repeatStatus', label: 'New / Repeat' },
  { key: 'customerEmail', label: 'Customer Email' },
  { key: 'customerPhone', label: 'Customer Phone' },
  { key: 'isPromo', label: 'Promo Booking' },
  { key: 'promotionTitle', label: 'Promotion' },
  { key: 'vendorName', label: 'Detailer / Vendor' },
  { key: 'vendorCompany', label: 'Vendor Company' },
  { key: 'serviceAddress', label: 'Service Address' },
  { key: 'postcode', label: 'Postcode' },
  { key: 'postTown', label: 'Post Town' },
  { key: 'addons', label: 'Add-ons' },
  { key: 'addonsCount', label: 'Add-ons Count' },
  { key: 'addonsTotal', label: 'Add-ons Total (£)' },
  { key: 'originalPrice', label: 'Original Price (£)' },
  { key: 'discountAmount', label: 'Discount (£)' },
  { key: 'finalPrice', label: 'Final Price (£)' },
  { key: 'platformFee', label: 'Platform Fee (£)' },
  { key: 'vendorPayout', label: 'Vendor Payout (£)' },
  { key: 'stripePaymentIntentId', label: 'Stripe Payment Intent' },
  { key: 'transactionReference', label: 'Transaction Reference' },
  { key: 'rating', label: 'Customer Rating' },
] as const;

export type BookingCsvColumnKey =
  (typeof BOOKING_CSV_COLUMN_DEFINITIONS)[number]['key'];

export interface ReportingQueryParams {
  startDate?: string;
  endDate?: string;
  groupBy?: ReportGroupBy;
  dateField?: ReportDateField;
  status?: BookingStatus;
  paymentStatus?: PaymentStatus;
  serviceType?: ServiceType;
  vehicleCategory?: string;
  promoFilter?: ReportPromoFilter;
  customerType?: ReportCustomerTypeFilter;
  vendorId?: string;
  postcode?: string;
  search?: string;
  page?: number;
  limit?: number;
  columns?: string;
}

export interface ReportingKpiSummary {
  totalBookings: number;
  confirmedPaidBookings: number;
  completedBookings: number;
  totalWashesFulfilled: number;
  promoWashesFulfilled: number;
  nonPromoWashesFulfilled: number;
  promoBookingsCount: number;
  promoWashesPending: number;
  promoFreeWashes: number;
  promoRevenue: number;
  nonPromoRevenue: number;
  cancelledBookings: number;
  cancelledRefundedCount: number;
  cancelledRefundedAmount: number;
  unpaidBookings: number;
  unpaidBookingsAmount: number;
  failedPayments: number;
  failedPaymentsAmount: number;
  refundedBookings: number;
  grossRevenue: number;
  netRevenue: number;
  totalDiscounts: number;
  refundedAmount: number;
  platformFees: number;
  vendorPayouts: number;
  averageOrderValue: number;
  completionRate: number;
  cancellationRate: number;
  returningCustomersCount: number;
  repeatWashesCount: number;
  newCustomerWashesCount: number;
  averageRating: number | null;
  totalReviews: number;
  voucherWashesCount?: number;
  cardWashesCount?: number;
  voucherWashValueTotal?: number;
  voucherVendorPayouts?: number;
}

export interface DueTodayWashItem {
  bookingId: string;
  bookingReference: string;
  customerName: string;
  vehicleSummary: string;
  vehicleCategory: string;
  bookingTime: string;
  status: BookingStatus;
  vendorName: string;
  isPromo: boolean;
}

export interface PendingWashesSchedule {
  overdueCount: number;
  dueTodayCount: number;
  dueThisWeekCount: number;
  dueThisMonthCount: number;
  dueThisYearCount: number;
  totalPendingWashes: number;
  unpaidPendingCount: number;
  dueTodayList: DueTodayWashItem[];
}

export interface BookingOutcomeRow {
  key:
    | 'promo_paid'
    | 'non_promo_paid'
    | 'cancelled_refunded'
    | 'unpaid'
    | 'failed';
  label: string;
  count: number;
  value: number;
  percentage: number;
}

export interface PromoStatusRow {
  key: 'completed' | 'active_pending' | 'cancelled_refunded' | 'unpaid_failed';
  label: string;
  count: number;
  washesPending: number;
  revenue: number;
}

export interface VehicleCategoryWashBreakdown {
  key: string;
  label: string;
  promoCount: number;
  nonPromoCount: number;
  totalCount: number;
  fulfilledCount: number;
  pendingCount: number;
  revenue: number;
  percentage: number;
}

export interface RevenueTimeseriesPoint {
  period: string;
  label: string;
  bookingsCount: number;
  paidCount: number;
  cancelledCount: number;
  failedCount: number;
  promoWashes: number;
  nonPromoWashes: number;
  repeatWashes: number;
  newWashes: number;
  revenue: number;
  platformFees: number;
  vendorPayouts: number;
}

export interface BreakdownItem {
  key: string;
  label: string;
  count: number;
  revenue: number;
  percentage: number;
}

export interface VendorPerformanceRow {
  vendorId: string;
  vendorName: string;
  companyName: string | null;
  approvalStatus: string;
  assignedBookings: number;
  completedBookings: number;
  cancelledBookings: number;
  completionRate: number;
  totalRevenue: number;
  vendorPayout: number;
  platformFee: number;
  averageRating: number | null;
  reviewCount: number;
}

export interface AddonAnalyticsRow {
  addonId: string;
  name: string;
  timesBooked: number;
  totalRevenue: number;
}

export interface PostcodeAnalyticsRow {
  postcodeArea: string;
  bookingsCount: number;
  revenue: number;
}

export interface CorporateSummary {
  totalEnquiries: number;
  newEnquiries: number;
  invoicedEnquiries: number;
  totalFleetVehiclesRequested: number;
}

export interface CustomerSummary {
  totalCustomersInPeriod: number;
  repeatCustomers: number;
  newCustomers: number;
  repeatWashes: number;
  newCustomerWashes: number;
}

export interface BookingReportRow {
  bookingId: string;
  bookingReference: string;
  createdAt: string;
  bookingTime: string;
  status: BookingStatus;
  paymentStatus: PaymentStatus;
  serviceType: ServiceType;
  vehicleCategory: string;
  vehicleType: string;
  vehicleSummary: string;
  registrationNumber: string;
  customerName: string;
  customerSegment: 'Individual' | 'Corporate';
  repeatStatus: 'New' | 'Repeat';
  customerEmail: string;
  customerPhone: string;
  isPromo: boolean;
  vendorId: string | null;
  vendorName: string;
  vendorCompany: string;
  serviceAddress: string;
  postcode: string;
  postTown: string;
  addons: string;
  addonsCount: number;
  addonsTotal: string;
  originalPrice: string;
  discountAmount: string;
  promotionTitle: string;
  finalPrice: string;
  platformFee: string;
  vendorPayout: string;
  stripePaymentIntentId: string;
  transactionReference: string;
  rating: number | null;
  paymentMethod?: string;
  creditsUsed?: number;
  cardAmount?: string;
  voucherCreditValue?: string;
}

export interface ReportingAnalyticsResponse {
  filters: {
    startDate: string | null;
    endDate: string | null;
    groupBy: ReportGroupBy;
    dateField: ReportDateField;
    status: BookingStatus | null;
    paymentStatus: PaymentStatus | null;
    serviceType: ServiceType | null;
    vehicleCategory: string | null;
    promoFilter: ReportPromoFilter;
    customerType: ReportCustomerTypeFilter;
    vendorId: string | null;
    postcode: string | null;
    search: string | null;
  };
  kpis: ReportingKpiSummary;
  pendingSchedule: PendingWashesSchedule;
  bookingOutcomes: BookingOutcomeRow[];
  promoStatusBreakdown: PromoStatusRow[];
  washesByVehicleCategory: VehicleCategoryWashBreakdown[];
  customerSegments: BreakdownItem[];
  timeseries: RevenueTimeseriesPoint[];
  byStatus: BreakdownItem[];
  byPaymentStatus: BreakdownItem[];
  byServiceType: BreakdownItem[];
  byVehicleCategory: BreakdownItem[];
  topAddons: AddonAnalyticsRow[];
  topPostcodes: PostcodeAnalyticsRow[];
  vendorPerformance: VendorPerformanceRow[];
  corporate: CorporateSummary;
  customers: CustomerSummary;
  bookings: {
    items: BookingReportRow[];
    total: number;
    page: number;
    limit: number;
    totalPages: number;
  };
}
