import * as crypto from 'crypto';
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  BookingStatus,
  BUSINESS_TIME_ZONE,
  normalizeVehicleCategoryKey,
  PaymentStatus,
  type AddonAnalyticsRow,
  type BookingOutcomeRow,
  type BookingReportRow,
  type BreakdownItem,
  type CorporateSummary,
  type CustomerSummary,
  type DueTodayWashItem,
  type PendingWashesSchedule,
  type PostcodeAnalyticsRow,
  type PromoStatusRow,
  type ReportCustomerTypeFilter,
  type ReportDateField,
  type ReportGroupBy,
  type ReportingAnalyticsResponse,
  type ReportingKpiSummary,
  type ReportPromoFilter,
  type RevenueTimeseriesPoint,
  type VehicleCategoryWashBreakdown,
  type VendorPerformanceRow,
} from '@nexa/shared';
import { Repository, SelectQueryBuilder } from 'typeorm';
import { AuditTrailService } from '../../common/audit/audit-trail.service';
import {
  Booking,
  CorporateFleetEnquiry,
  PromotionRedemption,
  User,
  VendorProfile,
} from '../../database/entities';
import {
  buildCsvString,
  resolveBookingCsvColumns,
  VENDOR_CSV_COLUMNS,
} from './csv.util';
import {
  buildBookingsExcelBuffer,
  buildVendorsExcelBuffer,
} from './excel.util';
import { buildReportPdfBuffer } from './pdf.util';
import { ReportingQueryDto } from './dto/reporting-query.dto';

const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const STATUS_LABELS: Record<string, string> = {
  booked: 'Booked',
  assigned: 'Assigned',
  accepted: 'Accepted',
  in_progress: 'In Progress',
  completed: 'Completed',
  cancelled: 'Cancelled',
};

const PAYMENT_STATUS_LABELS: Record<string, string> = {
  pending: 'Pending',
  processing: 'Processing',
  captured: 'Captured',
  failed: 'Failed',
  refunded: 'Refunded',
};

const SERVICE_TYPE_LABELS: Record<string, string> = {
  basic: 'Express Valet (Basic)',
  full: 'Full Valet',
  premium: 'Signature Detail (Premium)',
};

const VEHICLE_CATEGORY_LABELS: Record<string, string> = {
  small_car: 'Small Car',
  family_car: 'Family Car',
  large_suv_van: 'Large SUV / Van',
};

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function parseMoney(val: string | number | null | undefined): number {
  if (val === null || val === undefined || val === '') return 0;
  const parsed = typeof val === 'number' ? val : parseFloat(val);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function formatPersonName(
  user: Pick<User, 'firstName' | 'lastName' | 'displayName'> | null | undefined,
): string {
  if (!user) return '';
  const full = `${user.firstName ?? ''} ${user.lastName ?? ''}`.trim();
  return full || user.displayName || '';
}

function extractPostcodeArea(postcode: string | null | undefined): string {
  if (!postcode) return 'Unknown';
  const normalized = postcode.trim().toUpperCase();
  if (!normalized) return 'Unknown';
  const spaceIdx = normalized.indexOf(' ');
  if (spaceIdx > 0) return normalized.slice(0, spaceIdx);
  if (normalized.length > 3) return normalized.slice(0, normalized.length - 3);
  return normalized;
}

function toBusinessDayKey(date: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: BUSINESS_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function getBusinessPeriodBounds(now: Date = new Date()): {
  todayKey: string;
  weekEndKey: string;
  monthEndKey: string;
  yearEndKey: string;
} {
  const todayKey = toBusinessDayKey(now);
  const [yStr, mStr, dStr] = todayKey.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  const day = Number(dStr);

  const utcToday = new Date(Date.UTC(year, month - 1, day));
  const dow = utcToday.getUTCDay(); // 0=Sun..6=Sat
  const daysUntilSunday = dow === 0 ? 0 : 7 - dow;
  const sunday = new Date(utcToday);
  sunday.setUTCDate(utcToday.getUTCDate() + daysUntilSunday);

  const monthEnd = new Date(Date.UTC(year, month, 0));

  return {
    todayKey,
    weekEndKey: sunday.toISOString().slice(0, 10),
    monthEndKey: monthEnd.toISOString().slice(0, 10),
    yearEndKey: `${yStr}-12-31`,
  };
}

function getBucketForDate(
  date: Date,
  groupBy: ReportGroupBy,
): { period: string; label: string } {
  const dayKey = toBusinessDayKey(date); // YYYY-MM-DD in Europe/London
  const [yStr, mStr, dStr] = dayKey.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  const day = Number(dStr);

  if (groupBy === 'month') {
    const period = `${yStr}-${mStr}`;
    const label = new Intl.DateTimeFormat('en-GB', {
      month: 'short',
      year: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(Date.UTC(year, month - 1, 1)));
    return { period, label };
  }

  if (groupBy === 'week') {
    const utcDate = new Date(Date.UTC(year, month - 1, day));
    const dayOfWeek = utcDate.getUTCDay(); // 0=Sun..6=Sat
    const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
    const monday = new Date(utcDate);
    monday.setUTCDate(utcDate.getUTCDate() + diffToMonday);
    const period = monday.toISOString().slice(0, 10);
    const shortLabel = new Intl.DateTimeFormat('en-GB', {
      day: '2-digit',
      month: 'short',
      timeZone: 'UTC',
    }).format(monday);
    return { period, label: `Wk ${shortLabel}` };
  }

  const label = new Intl.DateTimeFormat('en-GB', {
    day: '2-digit',
    month: 'short',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(year, month - 1, day)));
  return { period: dayKey, label };
}

function getVehicleCategoryDisplay(vehicleType: string | null | undefined): {
  key: string;
  label: string;
} {
  if (!vehicleType) {
    return { key: 'unknown', label: 'Unknown' };
  }
  const key = normalizeVehicleCategoryKey(vehicleType);
  return {
    key,
    label: VEHICLE_CATEGORY_LABELS[key] ?? key,
  };
}

interface BookingEnrichmentContext {
  freeBookingIds: Set<string>;
  corporateEmails: Set<string>;
  firstNonCancelledByUser: Map<string, string>;
}

@Injectable()
export class ReportingService {
  private readonly logger = new Logger(ReportingService.name);

  constructor(
    @InjectRepository(Booking)
    private readonly bookingRepo: Repository<Booking>,
    @InjectRepository(VendorProfile)
    private readonly vendorRepo: Repository<VendorProfile>,
    @InjectRepository(CorporateFleetEnquiry)
    private readonly corporateRepo: Repository<CorporateFleetEnquiry>,
    @InjectRepository(PromotionRedemption)
    private readonly redemptionRepo: Repository<PromotionRedemption>,
    private readonly auditTrail: AuditTrailService,
  ) {}

  private parseDateBounds(
    startDate?: string,
    endDate?: string,
  ): { start: Date | null; end: Date | null } {
    let start: Date | null = null;
    let end: Date | null = null;

    if (startDate) {
      start = DATE_ONLY_REGEX.test(startDate)
        ? new Date(`${startDate}T00:00:00.000Z`)
        : new Date(startDate);
      if (Number.isNaN(start.getTime())) {
        throw new BadRequestException('Invalid startDate');
      }
    }

    if (endDate) {
      end = DATE_ONLY_REGEX.test(endDate)
        ? new Date(`${endDate}T23:59:59.999Z`)
        : new Date(endDate);
      if (Number.isNaN(end.getTime())) {
        throw new BadRequestException('Invalid endDate');
      }
    }

    if (start && end && start.getTime() > end.getTime()) {
      throw new BadRequestException(
        'startDate must be before or equal to endDate',
      );
    }

    return { start, end };
  }

  private buildFilteredBookingsQuery(
    query: ReportingQueryDto,
    start: Date | null,
    end: Date | null,
    dateField: ReportDateField,
  ): SelectQueryBuilder<Booking> {
    const qb = this.bookingRepo
      .createQueryBuilder('b')
      .leftJoinAndSelect('b.customer', 'customer')
      .leftJoinAndSelect('b.vehicle', 'vehicle')
      .leftJoinAndSelect('b.vendor', 'vendor')
      .leftJoinAndSelect('vendor.vendorProfile', 'vendorProfile')
      .leftJoinAndSelect('b.payment', 'payment')
      .leftJoinAndSelect('b.review', 'review')
      .leftJoinAndSelect('b.promotion', 'promotion');

    const dateCol = dateField === 'createdOn' ? 'b.createdOn' : 'b.bookingTime';
    if (start) {
      qb.andWhere(`${dateCol} >= :startDate`, { startDate: start });
    }
    if (end) {
      qb.andWhere(`${dateCol} <= :endDate`, { endDate: end });
    }
    if (query.status) {
      qb.andWhere('b.status = :status', { status: query.status });
    }
    if (query.paymentStatus) {
      qb.andWhere('b.paymentStatus = :paymentStatus', {
        paymentStatus: query.paymentStatus,
      });
    }
    if (query.serviceType) {
      qb.andWhere('b.serviceType = :serviceType', {
        serviceType: query.serviceType,
      });
    }
    if (query.vendorId) {
      qb.andWhere('b.vendorId = :vendorId', { vendorId: query.vendorId });
    }
    if (query.postcode?.trim()) {
      const normalizedPostcode = query.postcode.trim().toUpperCase();
      qb.andWhere("UPPER(COALESCE(b.postcode, '')) LIKE :postcode", {
        postcode: `${normalizedPostcode}%`,
      });
    }
    if (query.search?.trim()) {
      const term = `%${query.search.trim().toLowerCase()}%`;
      qb.andWhere(
        `(
          LOWER(b.bookingReference) LIKE :term OR
          LOWER(b.serviceAddress) LIKE :term OR
          LOWER(COALESCE(b.postcode, '')) LIKE :term OR
          LOWER(COALESCE(b.postTown, '')) LIKE :term OR
          LOWER(COALESCE(customer.displayName, '')) LIKE :term OR
          LOWER(COALESCE(customer.firstName, '')) LIKE :term OR
          LOWER(COALESCE(customer.lastName, '')) LIKE :term OR
          LOWER(COALESCE(customer.email, '')) LIKE :term OR
          LOWER(COALESCE(vehicle.registrationNumber, '')) LIKE :term OR
          LOWER(COALESCE(vehicle.make, '')) LIKE :term OR
          LOWER(COALESCE(vehicle.model, '')) LIKE :term
        )`,
        { term },
      );
    }

    qb.orderBy(dateCol, 'DESC').addOrderBy('b.createdOn', 'DESC');
    return qb;
  }

  private isPromoBooking(b: Booking, freeBookingIds: Set<string>): boolean {
    return Boolean(
      b.promotionId ||
      parseMoney(b.discountAmount) > 0 ||
      freeBookingIds.has(b.bookingId),
    );
  }

  private getCustomerSegment(
    b: Booking,
    corporateEmails: Set<string>,
  ): 'Individual' | 'Corporate' {
    const email = b.customer?.email?.trim().toLowerCase();
    return email && corporateEmails.has(email) ? 'Corporate' : 'Individual';
  }

  private isRepeatBooking(
    b: Booking,
    firstNonCancelledByUser: Map<string, string>,
  ): boolean {
    const firstId = firstNonCancelledByUser.get(b.userId);
    if (!firstId) return false;
    return firstId !== b.bookingId;
  }

  private applyDerivedFilters(
    bookings: Booking[],
    query: ReportingQueryDto,
    ctx: BookingEnrichmentContext,
  ): Booking[] {
    const vehicleCategoryFilter = query.vehicleCategory?.trim()
      ? normalizeVehicleCategoryKey(query.vehicleCategory)
      : null;
    const promoFilter: ReportPromoFilter = query.promoFilter ?? 'all';
    const customerTypeFilter: ReportCustomerTypeFilter =
      query.customerType ?? 'all';

    return bookings.filter((b) => {
      if (vehicleCategoryFilter) {
        const cat = getVehicleCategoryDisplay(b.vehicle?.vehicleType).key;
        if (cat !== vehicleCategoryFilter) return false;
      }
      if (promoFilter !== 'all') {
        const isPromo = this.isPromoBooking(b, ctx.freeBookingIds);
        if (promoFilter === 'promo' && !isPromo) return false;
        if (promoFilter === 'non_promo' && isPromo) return false;
      }
      if (customerTypeFilter !== 'all') {
        const seg = this.getCustomerSegment(
          b,
          ctx.corporateEmails,
        ).toLowerCase();
        if (seg !== customerTypeFilter) return false;
      }
      return true;
    });
  }

  private async loadEnrichmentContext(
    bookings: Booking[],
  ): Promise<BookingEnrichmentContext> {
    const customerIds = Array.from(
      new Set(bookings.map((b) => b.userId).filter(Boolean)),
    );
    const bookingIds = bookings.map((b) => b.bookingId).filter(Boolean);

    const [corporateRows, freeRedemptions, customerHistoryRows] =
      await Promise.all([
        this.corporateRepo.find({ select: ['businessEmail'] }),
        bookingIds.length > 0
          ? this.redemptionRepo
              .createQueryBuilder('r')
              .select('r.bookingId', 'bookingId')
              .where('r.bookingId IN (:...bookingIds)', { bookingIds })
              .andWhere('r.isFreeBooking = true')
              .getRawMany<{ bookingId: string }>()
          : Promise.resolve([]),
        customerIds.length > 0
          ? this.bookingRepo
              .createQueryBuilder('b')
              .select('b.bookingId', 'bookingId')
              .addSelect('b.userId', 'userId')
              .where('b.userId IN (:...customerIds)', { customerIds })
              .andWhere('b.status != :cancelled', {
                cancelled: BookingStatus.CANCELLED,
              })
              .orderBy('b.bookingTime', 'ASC')
              .addOrderBy('b.createdOn', 'ASC')
              .addOrderBy('b.bookingId', 'ASC')
              .getRawMany<{ bookingId: string; userId: string }>()
          : Promise.resolve([]),
      ]);

    const corporateEmails = new Set(
      corporateRows
        .map((c) => c.businessEmail?.trim().toLowerCase())
        .filter((e): e is string => Boolean(e)),
    );

    const freeBookingIds = new Set(freeRedemptions.map((r) => r.bookingId));

    const firstNonCancelledByUser = new Map<string, string>();
    for (const row of customerHistoryRows) {
      if (!firstNonCancelledByUser.has(row.userId)) {
        firstNonCancelledByUser.set(row.userId, row.bookingId);
      }
    }

    return { freeBookingIds, corporateEmails, firstNonCancelledByUser };
  }

  private toBookingReportRow(
    booking: Booking,
    ctx: BookingEnrichmentContext,
  ): BookingReportRow {
    const vehicle = booking.vehicle;
    const customer = booking.customer;
    const vendor = booking.vendor;
    const payment = booking.payment;
    const addons = Array.isArray(booking.addons) ? booking.addons : [];
    const addonsTotal = addons.reduce((s, a) => s + parseMoney(a.price), 0);
    const addonsSummary = addons
      .map((a) => `${a.name} (£${parseMoney(a.price).toFixed(2)})`)
      .join('; ');
    const cat = getVehicleCategoryDisplay(vehicle?.vehicleType);
    const isPromo = this.isPromoBooking(booking, ctx.freeBookingIds);
    const customerSegment = this.getCustomerSegment(
      booking,
      ctx.corporateEmails,
    );
    const repeatStatus =
      booking.status !== BookingStatus.CANCELLED &&
      this.isRepeatBooking(booking, ctx.firstNonCancelledByUser)
        ? 'Repeat'
        : 'New';

    return {
      bookingId: booking.bookingId,
      bookingReference: booking.bookingReference,
      createdAt: booking.createdOn.toISOString(),
      bookingTime: booking.bookingTime.toISOString(),
      status: booking.status,
      paymentStatus: booking.paymentStatus,
      serviceType: booking.serviceType,
      vehicleCategory: cat.label,
      vehicleType: vehicle?.vehicleType ?? 'unknown',
      vehicleSummary: vehicle
        ? `${vehicle.make} ${vehicle.model} (${vehicle.registrationNumber})`
        : booking.vehicleId,
      registrationNumber: vehicle?.registrationNumber ?? '',
      customerName: formatPersonName(customer) || 'Unknown',
      customerSegment,
      repeatStatus,
      customerEmail: customer?.email ?? '',
      customerPhone: customer?.phoneNumber ?? booking.servicePhone ?? '',
      isPromo,
      vendorId: booking.vendorId ?? null,
      vendorName: formatPersonName(vendor) || 'Unassigned',
      vendorCompany: vendor?.vendorProfile?.companyName ?? '',
      serviceAddress: booking.serviceAddress,
      postcode: booking.postcode ?? '',
      postTown: booking.postTown ?? '',
      addons: addonsSummary,
      addonsCount: addons.length,
      addonsTotal: addonsTotal.toFixed(2),
      originalPrice: (booking.originalPrice
        ? parseMoney(booking.originalPrice)
        : parseMoney(booking.price)
      ).toFixed(2),
      discountAmount: parseMoney(booking.discountAmount).toFixed(2),
      promotionTitle: booking.promotion?.title ?? '',
      finalPrice: parseMoney(booking.price).toFixed(2),
      platformFee: payment
        ? parseMoney(payment.platformFee).toFixed(2)
        : '0.00',
      vendorPayout: payment
        ? parseMoney(payment.vendorPayout).toFixed(2)
        : '0.00',
      stripePaymentIntentId: payment?.stripePaymentIntentId ?? '',
      transactionReference: payment?.transactionReference ?? '',
      rating: booking.review?.rating ?? null,
      paymentMethod: booking.paymentMethod ?? 'card',
      creditsUsed: booking.creditsUsed ?? 0,
      cardAmount: parseMoney(booking.cardAmount ?? booking.price).toFixed(2),
      voucherCreditValue: parseMoney(booking.voucherCreditValue).toFixed(2),
    };
  }

  private computeKpis(
    bookings: Booking[],
    ctx: BookingEnrichmentContext,
  ): ReportingKpiSummary {
    const totalBookings = bookings.length;
    let confirmedPaidBookings = 0;
    let completedBookings = 0;
    let promoWashesFulfilled = 0;
    let nonPromoWashesFulfilled = 0;
    let promoBookingsCount = 0;
    let promoWashesPending = 0;
    let promoFreeWashes = 0;
    let promoRevenue = 0;
    let nonPromoRevenue = 0;

    let cancelledBookings = 0;
    let cancelledRefundedCount = 0;
    let cancelledRefundedAmount = 0;
    let unpaidBookings = 0;
    let unpaidBookingsAmount = 0;
    let failedPayments = 0;
    let failedPaymentsAmount = 0;
    let refundedBookings = 0;

    let netRevenue = 0;
    let totalDiscounts = 0;
    let refundedAmount = 0;
    let platformFees = 0;
    let vendorPayouts = 0;
    let ratingSum = 0;
    let totalReviews = 0;
    let voucherWashesCount = 0;
    let cardWashesCount = 0;
    let voucherWashValueTotal = 0;
    let voucherVendorPayouts = 0;

    let repeatWashesCount = 0;
    let newCustomerWashesCount = 0;
    const returningCustomerIds = new Set<string>();

    for (const b of bookings) {
      const price = parseMoney(b.price);
      const isCancelled = b.status === BookingStatus.CANCELLED;
      const isCompleted = b.status === BookingStatus.COMPLETED;
      const isCaptured = b.paymentStatus === PaymentStatus.CAPTURED;
      const isRefunded = b.paymentStatus === PaymentStatus.REFUNDED;
      const isFailed = b.paymentStatus === PaymentStatus.FAILED;
      const isPromo = this.isPromoBooking(b, ctx.freeBookingIds);

      if (isPromo) promoBookingsCount += 1;
      if (ctx.freeBookingIds.has(b.bookingId)) promoFreeWashes += 1;

      if (isCompleted) {
        completedBookings += 1;
        if (isPromo) promoWashesFulfilled += 1;
        else nonPromoWashesFulfilled += 1;
      }

      if (isCancelled) cancelledBookings += 1;
      if (isRefunded) {
        refundedBookings += 1;
        refundedAmount += price;
      }

      if (isCancelled || isRefunded) {
        cancelledRefundedCount += 1;
        cancelledRefundedAmount += price;
      } else if (isFailed) {
        failedPayments += 1;
        failedPaymentsAmount += price;
      } else if (!isCaptured) {
        unpaidBookings += 1;
        unpaidBookingsAmount += price;
      }

      if (isCaptured && !isCancelled) {
        confirmedPaidBookings += 1;
        netRevenue += price;
        totalDiscounts += parseMoney(b.discountAmount);
        if (isPromo) {
          promoRevenue += price;
          if (!isCompleted) promoWashesPending += 1;
        } else {
          nonPromoRevenue += price;
        }
        if (b.payment) {
          platformFees += parseMoney(b.payment.platformFee);
          vendorPayouts += parseMoney(b.payment.vendorPayout);
        }
        if (
          (b.creditsUsed ?? 0) > 0 ||
          b.paymentMethod === 'credit' ||
          b.paymentMethod === 'split'
        ) {
          voucherWashesCount += 1;
          voucherWashValueTotal += parseMoney(b.voucherCreditValue);
          if (b.payment) {
            voucherVendorPayouts += parseMoney(b.payment.vendorPayout);
          }
        } else {
          cardWashesCount += 1;
        }
      }

      if (!isCancelled) {
        if (this.isRepeatBooking(b, ctx.firstNonCancelledByUser)) {
          repeatWashesCount += 1;
          returningCustomerIds.add(b.userId);
        } else {
          newCustomerWashesCount += 1;
        }
      }

      if (b.review && typeof b.review.rating === 'number') {
        ratingSum += b.review.rating;
        totalReviews += 1;
      }
    }

    const grossRevenue = round2(netRevenue + refundedAmount);

    return {
      totalBookings,
      confirmedPaidBookings,
      completedBookings,
      totalWashesFulfilled: completedBookings,
      promoWashesFulfilled,
      nonPromoWashesFulfilled,
      promoBookingsCount,
      promoWashesPending,
      promoFreeWashes,
      promoRevenue: round2(promoRevenue),
      nonPromoRevenue: round2(nonPromoRevenue),
      cancelledBookings,
      cancelledRefundedCount,
      cancelledRefundedAmount: round2(cancelledRefundedAmount),
      unpaidBookings,
      unpaidBookingsAmount: round2(unpaidBookingsAmount),
      failedPayments,
      failedPaymentsAmount: round2(failedPaymentsAmount),
      refundedBookings,
      grossRevenue,
      netRevenue: round2(netRevenue),
      totalDiscounts: round2(totalDiscounts),
      refundedAmount: round2(refundedAmount),
      platformFees: round2(platformFees),
      vendorPayouts: round2(vendorPayouts),
      averageOrderValue:
        confirmedPaidBookings > 0
          ? round2(netRevenue / confirmedPaidBookings)
          : 0,
      completionRate:
        totalBookings > 0
          ? round2((completedBookings / totalBookings) * 100)
          : 0,
      cancellationRate:
        totalBookings > 0
          ? round2((cancelledBookings / totalBookings) * 100)
          : 0,
      returningCustomersCount: returningCustomerIds.size,
      repeatWashesCount,
      newCustomerWashesCount,
      averageRating: totalReviews > 0 ? round2(ratingSum / totalReviews) : null,
      totalReviews,
      voucherWashesCount,
      cardWashesCount,
      voucherWashValueTotal: round2(voucherWashValueTotal),
      voucherVendorPayouts: round2(voucherVendorPayouts),
    };
  }

  private computePendingSchedule(
    allScopeBookings: Booking[],
    ctx: BookingEnrichmentContext,
    now: Date = new Date(),
  ): PendingWashesSchedule {
    const { todayKey, weekEndKey, monthEndKey, yearEndKey } =
      getBusinessPeriodBounds(now);

    let overdueCount = 0;
    let dueTodayCount = 0;
    let dueThisWeekCount = 0;
    let dueThisMonthCount = 0;
    let dueThisYearCount = 0;
    let totalPendingWashes = 0;
    let unpaidPendingCount = 0;
    const dueTodayList: DueTodayWashItem[] = [];

    for (const b of allScopeBookings) {
      if (
        b.status === BookingStatus.CANCELLED ||
        b.status === BookingStatus.COMPLETED ||
        b.paymentStatus === PaymentStatus.REFUNDED
      ) {
        continue;
      }

      if (b.paymentStatus !== PaymentStatus.CAPTURED) {
        unpaidPendingCount += 1;
        continue;
      }

      totalPendingWashes += 1;
      const dayKey = toBusinessDayKey(b.bookingTime);

      if (dayKey < todayKey) {
        overdueCount += 1;
      } else {
        if (dayKey === todayKey) {
          dueTodayCount += 1;
          dueTodayList.push({
            bookingId: b.bookingId,
            bookingReference: b.bookingReference,
            customerName: formatPersonName(b.customer) || 'Unknown',
            vehicleSummary: b.vehicle
              ? `${b.vehicle.make} ${b.vehicle.model} (${b.vehicle.registrationNumber})`
              : b.vehicleId,
            vehicleCategory: getVehicleCategoryDisplay(b.vehicle?.vehicleType)
              .label,
            bookingTime: b.bookingTime.toISOString(),
            status: b.status,
            vendorName: formatPersonName(b.vendor) || 'Unassigned',
            isPromo: this.isPromoBooking(b, ctx.freeBookingIds),
          });
        }
        if (dayKey <= weekEndKey) dueThisWeekCount += 1;
        if (dayKey <= monthEndKey) dueThisMonthCount += 1;
        if (dayKey <= yearEndKey) dueThisYearCount += 1;
      }
    }

    dueTodayList.sort((a, b) => a.bookingTime.localeCompare(b.bookingTime));

    return {
      overdueCount,
      dueTodayCount,
      dueThisWeekCount,
      dueThisMonthCount,
      dueThisYearCount,
      totalPendingWashes,
      unpaidPendingCount,
      dueTodayList,
    };
  }

  private computeBookingOutcomes(
    bookings: Booking[],
    ctx: BookingEnrichmentContext,
  ): BookingOutcomeRow[] {
    const total = bookings.length;
    const buckets: Record<
      BookingOutcomeRow['key'],
      { label: string; count: number; value: number }
    > = {
      promo_paid: { label: 'Promo Bookings (Paid)', count: 0, value: 0 },
      non_promo_paid: {
        label: 'Non-Promo Bookings (Paid)',
        count: 0,
        value: 0,
      },
      cancelled_refunded: {
        label: 'Cancelled / Refunded',
        count: 0,
        value: 0,
      },
      unpaid: { label: 'Unpaid Bookings', count: 0, value: 0 },
      failed: { label: 'Failed Payments', count: 0, value: 0 },
    };

    for (const b of bookings) {
      const price = parseMoney(b.price);
      if (
        b.status === BookingStatus.CANCELLED ||
        b.paymentStatus === PaymentStatus.REFUNDED
      ) {
        buckets.cancelled_refunded.count += 1;
        buckets.cancelled_refunded.value = round2(
          buckets.cancelled_refunded.value + price,
        );
      } else if (b.paymentStatus === PaymentStatus.FAILED) {
        buckets.failed.count += 1;
        buckets.failed.value = round2(buckets.failed.value + price);
      } else if (b.paymentStatus === PaymentStatus.CAPTURED) {
        const key = this.isPromoBooking(b, ctx.freeBookingIds)
          ? 'promo_paid'
          : 'non_promo_paid';
        buckets[key].count += 1;
        buckets[key].value = round2(buckets[key].value + price);
      } else {
        buckets.unpaid.count += 1;
        buckets.unpaid.value = round2(buckets.unpaid.value + price);
      }
    }

    return (
      [
        'promo_paid',
        'non_promo_paid',
        'cancelled_refunded',
        'unpaid',
        'failed',
      ] as const
    ).map((key) => ({
      key,
      label: buckets[key].label,
      count: buckets[key].count,
      value: buckets[key].value,
      percentage: total > 0 ? round2((buckets[key].count / total) * 100) : 0,
    }));
  }

  private computePromoStatusBreakdown(
    bookings: Booking[],
    ctx: BookingEnrichmentContext,
  ): PromoStatusRow[] {
    const promoBookings = bookings.filter((b) =>
      this.isPromoBooking(b, ctx.freeBookingIds),
    );
    const map: Record<PromoStatusRow['key'], PromoStatusRow> = {
      completed: {
        key: 'completed',
        label: 'Completed',
        count: 0,
        washesPending: 0,
        revenue: 0,
      },
      active_pending: {
        key: 'active_pending',
        label: 'Booked / In Progress',
        count: 0,
        washesPending: 0,
        revenue: 0,
      },
      cancelled_refunded: {
        key: 'cancelled_refunded',
        label: 'Cancelled / Refunded',
        count: 0,
        washesPending: 0,
        revenue: 0,
      },
      unpaid_failed: {
        key: 'unpaid_failed',
        label: 'Unpaid / Failed',
        count: 0,
        washesPending: 0,
        revenue: 0,
      },
    };

    for (const b of promoBookings) {
      const price = parseMoney(b.price);
      if (
        b.status === BookingStatus.CANCELLED ||
        b.paymentStatus === PaymentStatus.REFUNDED
      ) {
        map.cancelled_refunded.count += 1;
      } else if (b.paymentStatus !== PaymentStatus.CAPTURED) {
        map.unpaid_failed.count += 1;
      } else if (b.status === BookingStatus.COMPLETED) {
        map.completed.count += 1;
        map.completed.revenue = round2(map.completed.revenue + price);
      } else {
        map.active_pending.count += 1;
        map.active_pending.washesPending += 1;
        map.active_pending.revenue = round2(map.active_pending.revenue + price);
      }
    }

    return Object.values(map);
  }

  private computeWashesByVehicleCategory(
    bookings: Booking[],
    ctx: BookingEnrichmentContext,
  ): VehicleCategoryWashBreakdown[] {
    const total = bookings.length;
    const orderedKeys = ['small_car', 'family_car', 'large_suv_van'];
    const map = new Map<string, VehicleCategoryWashBreakdown>();

    for (const key of orderedKeys) {
      map.set(key, {
        key,
        label: VEHICLE_CATEGORY_LABELS[key],
        promoCount: 0,
        nonPromoCount: 0,
        totalCount: 0,
        fulfilledCount: 0,
        pendingCount: 0,
        revenue: 0,
        percentage: 0,
      });
    }

    for (const b of bookings) {
      const { key, label } = getVehicleCategoryDisplay(b.vehicle?.vehicleType);
      const entry = map.get(key) ?? {
        key,
        label,
        promoCount: 0,
        nonPromoCount: 0,
        totalCount: 0,
        fulfilledCount: 0,
        pendingCount: 0,
        revenue: 0,
        percentage: 0,
      };
      const isPromo = this.isPromoBooking(b, ctx.freeBookingIds);
      entry.totalCount += 1;
      if (isPromo) entry.promoCount += 1;
      else entry.nonPromoCount += 1;

      if (b.status === BookingStatus.COMPLETED) {
        entry.fulfilledCount += 1;
      } else if (
        b.status !== BookingStatus.CANCELLED &&
        b.paymentStatus === PaymentStatus.CAPTURED
      ) {
        entry.pendingCount += 1;
      }

      if (
        b.paymentStatus === PaymentStatus.CAPTURED &&
        b.status !== BookingStatus.CANCELLED
      ) {
        entry.revenue = round2(entry.revenue + parseMoney(b.price));
      }
      map.set(key, entry);
    }

    return Array.from(map.values())
      .filter((row) => orderedKeys.includes(row.key) || row.totalCount > 0)
      .map((row) => ({
        ...row,
        percentage: total > 0 ? round2((row.totalCount / total) * 100) : 0,
      }));
  }

  private computeTimeseries(
    bookings: Booking[],
    groupBy: ReportGroupBy,
    dateField: ReportDateField,
    ctx: BookingEnrichmentContext,
  ): RevenueTimeseriesPoint[] {
    const map = new Map<string, RevenueTimeseriesPoint>();

    for (const b of bookings) {
      const targetDate =
        dateField === 'createdOn' ? b.createdOn : b.bookingTime;
      const { period, label } = getBucketForDate(targetDate, groupBy);
      const entry = map.get(period) ?? {
        period,
        label,
        bookingsCount: 0,
        paidCount: 0,
        cancelledCount: 0,
        failedCount: 0,
        promoWashes: 0,
        nonPromoWashes: 0,
        repeatWashes: 0,
        newWashes: 0,
        revenue: 0,
        platformFees: 0,
        vendorPayouts: 0,
      };

      entry.bookingsCount += 1;
      if (b.status === BookingStatus.CANCELLED) {
        entry.cancelledCount += 1;
      } else {
        if (this.isRepeatBooking(b, ctx.firstNonCancelledByUser)) {
          entry.repeatWashes += 1;
        } else {
          entry.newWashes += 1;
        }
      }
      if (b.paymentStatus === PaymentStatus.FAILED) {
        entry.failedCount += 1;
      }
      if (
        b.paymentStatus === PaymentStatus.CAPTURED &&
        b.status !== BookingStatus.CANCELLED
      ) {
        entry.paidCount += 1;
        if (this.isPromoBooking(b, ctx.freeBookingIds)) {
          entry.promoWashes += 1;
        } else {
          entry.nonPromoWashes += 1;
        }
        entry.revenue = round2(entry.revenue + parseMoney(b.price));
        if (b.payment) {
          entry.platformFees = round2(
            entry.platformFees + parseMoney(b.payment.platformFee),
          );
          entry.vendorPayouts = round2(
            entry.vendorPayouts + parseMoney(b.payment.vendorPayout),
          );
        }
      }

      map.set(period, entry);
    }

    return Array.from(map.values()).sort((a, b) =>
      a.period.localeCompare(b.period),
    );
  }

  private computeBreakdown(
    bookings: Booking[],
    getKey: (b: Booking) => string,
    labelMap?: Record<string, string>,
  ): BreakdownItem[] {
    const total = bookings.length;
    const map = new Map<string, { count: number; revenue: number }>();

    for (const b of bookings) {
      const key = getKey(b) || 'unknown';
      const existing = map.get(key) ?? { count: 0, revenue: 0 };
      existing.count += 1;
      if (
        b.paymentStatus === PaymentStatus.CAPTURED &&
        b.status !== BookingStatus.CANCELLED
      ) {
        existing.revenue = round2(existing.revenue + parseMoney(b.price));
      }
      map.set(key, existing);
    }

    return Array.from(map.entries())
      .map(([key, stats]) => ({
        key,
        label:
          labelMap?.[key] ??
          key.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
        count: stats.count,
        revenue: stats.revenue,
        percentage: total > 0 ? round2((stats.count / total) * 100) : 0,
      }))
      .sort((a, b) => b.count - a.count);
  }

  private computeTopAddons(bookings: Booking[]): AddonAnalyticsRow[] {
    const map = new Map<string, AddonAnalyticsRow>();

    for (const b of bookings) {
      if (b.status === BookingStatus.CANCELLED) continue;
      const isPaid = b.paymentStatus === PaymentStatus.CAPTURED;
      const addons = Array.isArray(b.addons) ? b.addons : [];
      for (const addon of addons) {
        const key = addon.addonId || addon.name;
        const existing = map.get(key) ?? {
          addonId: addon.addonId,
          name: addon.name,
          timesBooked: 0,
          totalRevenue: 0,
        };
        existing.timesBooked += 1;
        if (isPaid) {
          existing.totalRevenue = round2(
            existing.totalRevenue + parseMoney(addon.price),
          );
        }
        map.set(key, existing);
      }
    }

    return Array.from(map.values()).sort(
      (a, b) =>
        b.timesBooked - a.timesBooked || b.totalRevenue - a.totalRevenue,
    );
  }

  private computeTopPostcodes(bookings: Booking[]): PostcodeAnalyticsRow[] {
    const map = new Map<string, PostcodeAnalyticsRow>();

    for (const b of bookings) {
      const area = extractPostcodeArea(b.postcode);
      const existing = map.get(area) ?? {
        postcodeArea: area,
        bookingsCount: 0,
        revenue: 0,
      };
      existing.bookingsCount += 1;
      if (
        b.paymentStatus === PaymentStatus.CAPTURED &&
        b.status !== BookingStatus.CANCELLED
      ) {
        existing.revenue = round2(existing.revenue + parseMoney(b.price));
      }
      map.set(area, existing);
    }

    return Array.from(map.values())
      .sort(
        (a, b) => b.bookingsCount - a.bookingsCount || b.revenue - a.revenue,
      )
      .slice(0, 12);
  }

  private computeVendorPerformance(
    bookings: Booking[],
    vendors: VendorProfile[],
    vendorIdFilter?: string,
  ): VendorPerformanceRow[] {
    const map = new Map<
      string,
      {
        vendorId: string;
        vendorName: string;
        companyName: string | null;
        approvalStatus: string;
        assignedBookings: number;
        completedBookings: number;
        cancelledBookings: number;
        totalRevenue: number;
        vendorPayout: number;
        platformFee: number;
        ratingSum: number;
        reviewCount: number;
      }
    >();

    for (const vp of vendors) {
      if (vendorIdFilter && vp.vendorId !== vendorIdFilter) continue;
      map.set(vp.vendorId, {
        vendorId: vp.vendorId,
        vendorName: formatPersonName(vp.user) || 'Unnamed Vendor',
        companyName: vp.companyName ?? null,
        approvalStatus: vp.approvalStatus,
        assignedBookings: 0,
        completedBookings: 0,
        cancelledBookings: 0,
        totalRevenue: 0,
        vendorPayout: 0,
        platformFee: 0,
        ratingSum: 0,
        reviewCount: 0,
      });
    }

    for (const b of bookings) {
      if (!b.vendorId) continue;
      let row = map.get(b.vendorId);
      if (!row) {
        row = {
          vendorId: b.vendorId,
          vendorName: formatPersonName(b.vendor) || 'Vendor',
          companyName: b.vendor?.vendorProfile?.companyName ?? null,
          approvalStatus: b.vendor?.vendorProfile?.approvalStatus ?? 'UNKNOWN',
          assignedBookings: 0,
          completedBookings: 0,
          cancelledBookings: 0,
          totalRevenue: 0,
          vendorPayout: 0,
          platformFee: 0,
          ratingSum: 0,
          reviewCount: 0,
        };
        map.set(b.vendorId, row);
      }

      row.assignedBookings += 1;
      if (b.status === BookingStatus.COMPLETED) row.completedBookings += 1;
      if (b.status === BookingStatus.CANCELLED) row.cancelledBookings += 1;
      if (
        b.paymentStatus === PaymentStatus.CAPTURED &&
        b.status !== BookingStatus.CANCELLED
      ) {
        row.totalRevenue = round2(row.totalRevenue + parseMoney(b.price));
        if (b.payment) {
          row.vendorPayout = round2(
            row.vendorPayout + parseMoney(b.payment.vendorPayout),
          );
          row.platformFee = round2(
            row.platformFee + parseMoney(b.payment.platformFee),
          );
        }
      }
      if (b.review && typeof b.review.rating === 'number') {
        row.ratingSum += b.review.rating;
        row.reviewCount += 1;
      }
    }

    return Array.from(map.values())
      .map((v) => ({
        vendorId: v.vendorId,
        vendorName: v.vendorName,
        companyName: v.companyName,
        approvalStatus: v.approvalStatus,
        assignedBookings: v.assignedBookings,
        completedBookings: v.completedBookings,
        cancelledBookings: v.cancelledBookings,
        completionRate:
          v.assignedBookings > 0
            ? round2((v.completedBookings / v.assignedBookings) * 100)
            : 0,
        totalRevenue: v.totalRevenue,
        vendorPayout: v.vendorPayout,
        platformFee: v.platformFee,
        averageRating:
          v.reviewCount > 0 ? round2(v.ratingSum / v.reviewCount) : null,
        reviewCount: v.reviewCount,
      }))
      .sort(
        (a, b) =>
          b.totalRevenue - a.totalRevenue ||
          b.assignedBookings - a.assignedBookings,
      );
  }

  private async computeCorporateSummary(
    start: Date | null,
    end: Date | null,
  ): Promise<CorporateSummary> {
    const qb = this.corporateRepo.createQueryBuilder('c');
    if (start) {
      qb.andWhere('c.createdOn >= :startDate', { startDate: start });
    }
    if (end) {
      qb.andWhere('c.createdOn <= :endDate', { endDate: end });
    }
    const enquiries = await qb.getMany();
    return {
      totalEnquiries: enquiries.length,
      newEnquiries: enquiries.filter((e) => e.status === 'new').length,
      invoicedEnquiries: enquiries.filter((e) => e.status === 'invoiced')
        .length,
      totalFleetVehiclesRequested: enquiries.reduce(
        (sum, e) => sum + (e.fleetSize || 0),
        0,
      ),
    };
  }

  private computeCustomerSummary(
    bookings: Booking[],
    kpis: ReportingKpiSummary,
  ): CustomerSummary {
    const customerIds = Array.from(
      new Set(bookings.map((b) => b.userId).filter(Boolean)),
    );
    return {
      totalCustomersInPeriod: customerIds.length,
      repeatCustomers: kpis.returningCustomersCount,
      newCustomers: Math.max(
        0,
        customerIds.length - kpis.returningCustomersCount,
      ),
      repeatWashes: kpis.repeatWashesCount,
      newCustomerWashes: kpis.newCustomerWashesCount,
    };
  }

  private async loadFilteredBookingsWithContext(
    query: ReportingQueryDto,
    includeDateBounds: boolean,
  ): Promise<{
    bookings: Booking[];
    ctx: BookingEnrichmentContext;
    start: Date | null;
    end: Date | null;
  }> {
    const dateField: ReportDateField = query.dateField ?? 'bookingTime';
    const { start, end } = includeDateBounds
      ? this.parseDateBounds(query.startDate, query.endDate)
      : { start: null, end: null };

    const rawBookings = await this.buildFilteredBookingsQuery(
      query,
      includeDateBounds ? start : null,
      includeDateBounds ? end : null,
      dateField,
    ).getMany();

    const ctx = await this.loadEnrichmentContext(rawBookings);
    const bookings = this.applyDerivedFilters(rawBookings, query, ctx);

    return { bookings, ctx, start, end };
  }

  private async buildAnalyticsSnapshot(query: ReportingQueryDto): Promise<{
    analytics: Omit<ReportingAnalyticsResponse, 'bookings'>;
    rows: BookingReportRow[];
  }> {
    const groupBy: ReportGroupBy = query.groupBy ?? 'day';
    const dateField: ReportDateField = query.dateField ?? 'bookingTime';
    const { start, end } = this.parseDateBounds(query.startDate, query.endDate);

    const hasDateFilter = Boolean(start || end);

    const [{ bookings, ctx }, pendingScopeBookings, vendors, corporate] =
      await Promise.all([
        this.loadFilteredBookingsWithContext(query, true),
        hasDateFilter
          ? this.buildFilteredBookingsQuery(
              {
                ...query,
                status: undefined,
                paymentStatus: undefined,
              },
              null,
              null,
              dateField,
            ).getMany()
          : Promise.resolve(null),
        this.vendorRepo.find({ relations: ['user'] }),
        this.computeCorporateSummary(start, end),
      ]);

    const pendingSource = pendingScopeBookings
      ? this.applyDerivedFilters(
          pendingScopeBookings,
          { ...query, status: undefined, paymentStatus: undefined },
          await this.loadEnrichmentContext(pendingScopeBookings),
        )
      : bookings;

    const kpis = this.computeKpis(bookings, ctx);
    const customers = this.computeCustomerSummary(bookings, kpis);
    const rows = bookings.map((b) => this.toBookingReportRow(b, ctx));

    const analytics: Omit<ReportingAnalyticsResponse, 'bookings'> = {
      filters: {
        startDate: query.startDate ?? null,
        endDate: query.endDate ?? null,
        groupBy,
        dateField,
        status: query.status ?? null,
        paymentStatus: query.paymentStatus ?? null,
        serviceType: query.serviceType ?? null,
        vehicleCategory: query.vehicleCategory?.trim()
          ? normalizeVehicleCategoryKey(query.vehicleCategory)
          : null,
        promoFilter: query.promoFilter ?? 'all',
        customerType: query.customerType ?? 'all',
        vendorId: query.vendorId ?? null,
        postcode: query.postcode?.trim() || null,
        search: query.search?.trim() || null,
      },
      kpis,
      pendingSchedule: this.computePendingSchedule(pendingSource, ctx),
      bookingOutcomes: this.computeBookingOutcomes(bookings, ctx),
      promoStatusBreakdown: this.computePromoStatusBreakdown(bookings, ctx),
      washesByVehicleCategory: this.computeWashesByVehicleCategory(
        bookings,
        ctx,
      ),
      customerSegments: this.computeBreakdown(bookings, (b) =>
        this.getCustomerSegment(b, ctx.corporateEmails),
      ),
      timeseries: this.computeTimeseries(bookings, groupBy, dateField, ctx),
      byStatus: this.computeBreakdown(bookings, (b) => b.status, STATUS_LABELS),
      byPaymentStatus: this.computeBreakdown(
        bookings,
        (b) => b.paymentStatus,
        PAYMENT_STATUS_LABELS,
      ),
      byServiceType: this.computeBreakdown(
        bookings,
        (b) => b.serviceType,
        SERVICE_TYPE_LABELS,
      ),
      byVehicleCategory: this.computeBreakdown(
        bookings,
        (b) => getVehicleCategoryDisplay(b.vehicle?.vehicleType).key,
        VEHICLE_CATEGORY_LABELS,
      ),
      topAddons: this.computeTopAddons(bookings),
      topPostcodes: this.computeTopPostcodes(bookings),
      vendorPerformance: this.computeVendorPerformance(
        bookings,
        vendors,
        query.vendorId,
      ),
      corporate,
      customers,
    };

    return { analytics, rows };
  }

  private async recordExportAudit(
    entityType: string,
    action: string,
    actorId: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    try {
      await this.auditTrail.record(
        entityType,
        crypto.randomUUID(),
        action,
        null,
        metadata,
        actorId,
      );
    } catch (err) {
      this.logger.warn(
        `Failed to record audit trail for ${action}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async getAnalytics(
    query: ReportingQueryDto,
  ): Promise<ReportingAnalyticsResponse> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 25;
    const { analytics, rows } = await this.buildAnalyticsSnapshot(query);

    const total = rows.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const safePage = Math.min(page, totalPages);
    const offset = (safePage - 1) * limit;

    return {
      ...analytics,
      bookings: {
        items: rows.slice(offset, offset + limit),
        total,
        page: safePage,
        limit,
        totalPages,
      },
    };
  }

  async getBookingsTable(
    query: ReportingQueryDto,
  ): Promise<ReportingAnalyticsResponse['bookings']> {
    const page = query.page ?? 1;
    const limit = query.limit ?? 25;
    const { bookings, ctx } = await this.loadFilteredBookingsWithContext(
      query,
      true,
    );

    const allRows = bookings.map((b) => this.toBookingReportRow(b, ctx));
    const total = allRows.length;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const safePage = Math.min(page, totalPages);
    const offset = (safePage - 1) * limit;

    return {
      items: allRows.slice(offset, offset + limit),
      total,
      page: safePage,
      limit,
      totalPages,
    };
  }

  async exportBookingsCsv(
    query: ReportingQueryDto,
    actorId: string,
  ): Promise<{ csv: string; filename: string; rowCount: number }> {
    const dateField: ReportDateField = query.dateField ?? 'bookingTime';
    const { bookings, ctx } = await this.loadFilteredBookingsWithContext(
      query,
      true,
    );

    const rows = bookings.map((b) => this.toBookingReportRow(b, ctx));
    const columns = resolveBookingCsvColumns(query.columns);
    const csv = buildCsvString(rows, columns);

    const dateStamp = toBusinessDayKey(new Date());
    const filename = `nexa-bookings-report-${dateStamp}.csv`;

    await this.recordExportAudit(
      'BOOKING_REPORT',
      'EXPORT_BOOKINGS_CSV',
      actorId,
      {
        rowCount: rows.length,
        columns: columns.map((c) => c.key),
        filters: {
          startDate: query.startDate ?? null,
          endDate: query.endDate ?? null,
          dateField,
          status: query.status ?? null,
          paymentStatus: query.paymentStatus ?? null,
          serviceType: query.serviceType ?? null,
          vehicleCategory: query.vehicleCategory ?? null,
          promoFilter: query.promoFilter ?? 'all',
          customerType: query.customerType ?? 'all',
          vendorId: query.vendorId ?? null,
          postcode: query.postcode ?? null,
          search: query.search ?? null,
        },
      },
    );

    return { csv, filename, rowCount: rows.length };
  }

  async exportBookingsExcel(
    query: ReportingQueryDto,
    actorId: string,
  ): Promise<{ buffer: Buffer; filename: string; rowCount: number }> {
    const { analytics, rows } = await this.buildAnalyticsSnapshot(query);
    const buffer = await buildBookingsExcelBuffer(
      analytics,
      rows,
      query.columns,
    );
    const dateStamp = toBusinessDayKey(new Date());
    const filename = `nexa-bookings-report-${dateStamp}.xlsx`;

    await this.recordExportAudit(
      'BOOKING_REPORT',
      'EXPORT_BOOKINGS_EXCEL',
      actorId,
      {
        rowCount: rows.length,
        filters: analytics.filters,
      },
    );

    return { buffer, filename, rowCount: rows.length };
  }

  async exportBookingsPdf(
    query: ReportingQueryDto,
    actorId: string,
  ): Promise<{ buffer: Buffer; filename: string; rowCount: number }> {
    const { analytics, rows } = await this.buildAnalyticsSnapshot(query);
    const buffer = await buildReportPdfBuffer(analytics, rows, query.columns);
    const dateStamp = toBusinessDayKey(new Date());
    const filename = `nexa-bookings-report-${dateStamp}.pdf`;

    await this.recordExportAudit(
      'BOOKING_REPORT',
      'EXPORT_BOOKINGS_PDF',
      actorId,
      {
        rowCount: rows.length,
        filters: analytics.filters,
      },
    );

    return { buffer, filename, rowCount: rows.length };
  }

  async exportVendorsCsv(
    query: ReportingQueryDto,
    actorId: string,
  ): Promise<{ csv: string; filename: string; rowCount: number }> {
    const dateField: ReportDateField = query.dateField ?? 'bookingTime';
    const [{ bookings }, vendors] = await Promise.all([
      this.loadFilteredBookingsWithContext(query, true),
      this.vendorRepo.find({ relations: ['user'] }),
    ]);

    const rows = this.computeVendorPerformance(
      bookings,
      vendors,
      query.vendorId,
    );
    const csv = buildCsvString(rows, VENDOR_CSV_COLUMNS);
    const dateStamp = toBusinessDayKey(new Date());
    const filename = `nexa-vendor-performance-${dateStamp}.csv`;

    await this.recordExportAudit(
      'VENDOR_REPORT',
      'EXPORT_VENDORS_CSV',
      actorId,
      {
        rowCount: rows.length,
        filters: {
          startDate: query.startDate ?? null,
          endDate: query.endDate ?? null,
          dateField,
          vendorId: query.vendorId ?? null,
        },
      },
    );

    return { csv, filename, rowCount: rows.length };
  }

  async exportVendorsExcel(
    query: ReportingQueryDto,
    actorId: string,
  ): Promise<{ buffer: Buffer; filename: string; rowCount: number }> {
    const { analytics } = await this.buildAnalyticsSnapshot(query);
    const rows = analytics.vendorPerformance;
    const buffer = await buildVendorsExcelBuffer(rows, analytics.filters);
    const dateStamp = toBusinessDayKey(new Date());
    const filename = `nexa-vendor-performance-${dateStamp}.xlsx`;

    await this.recordExportAudit(
      'VENDOR_REPORT',
      'EXPORT_VENDORS_EXCEL',
      actorId,
      {
        rowCount: rows.length,
        filters: analytics.filters,
      },
    );

    return { buffer, filename, rowCount: rows.length };
  }
}
