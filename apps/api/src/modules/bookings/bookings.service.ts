import * as crypto from 'crypto';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectRepository } from '@nestjs/typeorm';
import {
  BookingPaymentMethod,
  BookingStatus,
  ServiceType,
  BOOKING_FEE,
  PaymentStatus,
  BLOCKED_BOOKING_DATES_KEY,
  BLOCKED_BOOKING_SLOTS_KEY,
  findBlockedDate,
  findBlockedSlot,
  parseBlockedBookingDates,
  parseBlockedBookingSlots,
  toBusinessDateKey,
  toBusinessHour,
} from '@nexa/shared';
import type { BookingResponse } from '@nexa/shared';
import { DataSource, In, Repository } from 'typeorm';
import {
  Booking,
  Payment,
  Vehicle,
  ServiceAddon,
  Review,
} from '../../database/entities';
import {
  AdminRebookDto,
  CreateBatchBookingDto,
  CreateBookingDto,
  RebookDto,
} from './dto/create-booking.dto';
import { CreateReviewDto } from './dto/create-review.dto';
import {
  UpdateCustomerBookingDto,
  AdminUpdateBookingDto,
} from './dto/update-booking.dto';
import {
  BookingCancelledEvent,
  BookingCreatedEvent,
  BookingPaymentLinkEvent,
  BookingStatusChangedEvent,
} from './events/booking.events';
import { SettingsService } from '../settings/settings.service';
import { PromotionsService } from '../promotions/promotions.service';
import { VouchersService } from '../vouchers/vouchers.service';

const PLATFORM_FEE_RATE = 0.15;

function computeBookingPayout(grossAmount: number): {
  platformFee: string;
  vendorPayout: string;
} {
  const platformFee = Math.round(grossAmount * PLATFORM_FEE_RATE * 100) / 100;
  const vendorPayout = Math.round((grossAmount - platformFee) * 100) / 100;
  return {
    platformFee: platformFee.toFixed(2),
    vendorPayout: vendorPayout.toFixed(2),
  };
}

/** Valid status transitions */
const TRANSITIONS: Record<string, string[]> = {
  [BookingStatus.BOOKED]: [
    BookingStatus.ASSIGNED,
    BookingStatus.ACCEPTED,
    BookingStatus.CANCELLED,
  ],
  [BookingStatus.ASSIGNED]: [
    BookingStatus.BOOKED,
    BookingStatus.ACCEPTED,
    BookingStatus.CANCELLED,
  ],
  [BookingStatus.ACCEPTED]: [
    BookingStatus.IN_PROGRESS,
    BookingStatus.CANCELLED,
  ],
  [BookingStatus.IN_PROGRESS]: [
    BookingStatus.COMPLETED,
    BookingStatus.CANCELLED,
  ],
  [BookingStatus.COMPLETED]: [],
  [BookingStatus.CANCELLED]: [],
};

@Injectable()
export class BookingsService {
  private readonly logger = new Logger(BookingsService.name);

  constructor(
    @InjectRepository(Booking)
    private readonly bookingRepo: Repository<Booking>,
    @InjectRepository(Vehicle)
    private readonly vehicleRepo: Repository<Vehicle>,
    @InjectRepository(ServiceAddon)
    private readonly addonRepo: Repository<ServiceAddon>,
    @InjectRepository(Review)
    private readonly reviewRepo: Repository<Review>,
    private readonly events: EventEmitter2,
    private readonly settingsService: SettingsService,
    private readonly promotionsService: PromotionsService,
    @Optional()
    @InjectRepository(Payment)
    private readonly paymentRepo?: Repository<Payment>,
    @Optional()
    private readonly dataSource?: DataSource,
    @Optional()
    private readonly vouchersService?: VouchersService,
  ) {}

  // resolve price based on vehicle category with fallback defaults
  async getBasePriceForCategory(vehicleType: string): Promise<number> {
    const {
      normalizeVehicleCategoryKey,
      resolveCategoryPrice,
      DEFAULT_CATEGORY_PRICES,
    } = await import('@nexa/shared');
    const key = normalizeVehicleCategoryKey(vehicleType);
    const fallbackPrice = DEFAULT_CATEGORY_PRICES[key] ?? 0.0;

    try {
      const categoriesSetting =
        await this.settingsService.findOne('vehicle_categories');
      if (categoriesSetting && categoriesSetting.value) {
        const categories = JSON.parse(categoriesSetting.value);
        const config = categories[key];
        if (config) {
          const price = resolveCategoryPrice(config);
          if (price > 0) return price;
        }
      }
      return fallbackPrice;
    } catch {
      return fallbackPrice;
    }
  }

  async getBookingFee(): Promise<number> {
    let fee = BOOKING_FEE;
    try {
      const setting = await this.settingsService.findOne('booking_fee');
      if (setting && setting.value) {
        fee = setting.value;
      }
    } catch {
      // Fallback gracefully
    }
    const parsed = parseFloat(fee);
    return Number.isNaN(parsed) ? 0.0 : parsed;
  }

  /**
   * Reject bookings that fall on an admin-blocked day or blocked time slot
   * (Europe/London calendar day & hour).
   */
  async assertBookingDateNotBlocked(bookingTime: Date): Promise<void> {
    const dateKey = toBusinessDateKey(bookingTime);
    const [dateSetting, slotSetting] = await Promise.all([
      this.settingsService.findOne(BLOCKED_BOOKING_DATES_KEY),
      this.settingsService.findOne(BLOCKED_BOOKING_SLOTS_KEY),
    ]);

    const blockedDay = findBlockedDate(
      dateKey,
      parseBlockedBookingDates(dateSetting?.value),
    );
    if (blockedDay) {
      throw new BadRequestException(
        'Bookings are not available on the selected date. Please choose another day.',
      );
    }

    const hour = toBusinessHour(bookingTime);
    const blockedSlot = findBlockedSlot(
      dateKey,
      hour,
      parseBlockedBookingSlots(slotSetting?.value),
    );
    if (blockedSlot) {
      throw new BadRequestException(
        'The selected time slot is unavailable. Please choose another time or day.',
      );
    }
  }

  async create(userId: string, dto: CreateBookingDto): Promise<Booking> {
    // Verify the vehicle belongs to the user
    const vehicle = await this.verifyMyVehicle(dto, userId);
    if (!vehicle) {
      throw new BadRequestException(
        'Vehicle not found or does not belong to you',
      );
    }

    const bookingTime = new Date(dto.bookingTime);
    if (bookingTime.getTime() - Date.now() < 48 * 60 * 60 * 1000 - 60000) {
      throw new BadRequestException(
        'Booking must be at least 48 hours in advance',
      );
    }
    await this.assertBookingDateNotBlocked(bookingTime);

    // Mini Valet is the single base service; price is driven by vehicle category.
    const servicePriceOnly = await this.getBasePriceForCategory(
      vehicle.vehicleType,
    );
    let basePrice = servicePriceOnly;
    let addonsSnapshot: { addonId: string; name: string; price: string }[] = [];

    if (dto.addonIds && dto.addonIds.length > 0) {
      const addons = await this.addonRepo.find({
        where: { addonId: In(dto.addonIds), isActive: true },
      });

      if (addons.length !== dto.addonIds.length) {
        throw new BadRequestException(
          'One or more selected add-ons are invalid or inactive',
        );
      }

      addonsSnapshot = addons.map((a) => ({
        addonId: a.addonId,
        name: a.name,
        price: a.price,
      }));

      const addonsTotal = addons.reduce(
        (sum, a) => sum + parseFloat(a.price),
        0,
      );
      basePrice += addonsTotal;
    }

    // Add the dynamic booking & protection fee
    const dynamicFee = await this.getBookingFee();
    basePrice += dynamicFee;

    // --- Promotion discount logic ---
    const promo = await this.promotionsService.findBestActivePromotion(userId);
    let discountAmount = 0;
    let isFreeBooking = false;
    const originalPrice = basePrice;

    if (promo) {
      const result = await this.promotionsService.calculateDiscount(
        promo,
        userId,
        basePrice,
        servicePriceOnly,
      );
      discountAmount = result.discount;
      isFreeBooking = result.isFree;
    }

    const finalPrice = Math.max(0, basePrice - discountAmount);

    const bookingReference =
      'BKG-' + crypto.randomBytes(4).toString('hex').toUpperCase();

    const booking = this.bookingRepo.create({
      userId,
      bookingReference,
      vehicleId: dto.vehicleId,
      serviceType: dto.serviceType ?? ServiceType.BASIC,
      bookingTime: new Date(dto.bookingTime),
      serviceAddress: dto.serviceAddress.trim(),
      servicePhone: dto.servicePhone ? dto.servicePhone.trim() : null,
      latitude: dto.latitude?.toString() ?? null,
      longitude: dto.longitude?.toString() ?? null,
      price: finalPrice.toFixed(2),
      addons: addonsSnapshot,
      agreedSafeSpace: dto.agreedSafeSpace,
      agreedDetailsCorrect: dto.agreedDetailsCorrect,
      status: BookingStatus.BOOKED,
      promotionId: promo?.promotionId ?? null,
      originalPrice: promo ? originalPrice.toFixed(2) : null,
      discountAmount: promo ? discountAmount.toFixed(2) : null,
      addressLine1: dto.addressLine1 ?? null,
      addressLine2: dto.addressLine2 ?? null,
      addressLine3: dto.addressLine3 ?? null,
      postTown: dto.postTown ?? null,
      postcode: dto.postcode ?? null,
      uprn: dto.uprn ?? null,
      paymentStatus: PaymentStatus.PENDING,
    });

    const saved = await this.bookingRepo.save(booking);

    // Record promotion redemption (for bonanza counting and audit)
    if (promo && !dto.useCredits) {
      await this.promotionsService.recordRedemption(
        promo.promotionId,
        userId,
        saved.bookingId,
        discountAmount,
        isFreeBooking,
      );
    }

    if (dto.useCredits && this.vouchersService) {
      const preview = await this.vouchersService.previewCheckout(userId, {
        vehicleIds: [dto.vehicleId],
        addonIdsByVehicle: { [dto.vehicleId]: dto.addonIds ?? [] },
        bookingTime: bookingTime.toISOString(),
      });
      if (!preview.hasValidCredits || !preview.vehicles[0]?.creditApplicable) {
        await this.bookingRepo.delete({ bookingId: saved.bookingId });
        throw new BadRequestException(
          preview.vehicles[0]?.creditReasonBlocked ??
            'No eligible voucher credits available',
        );
      }
      if (preview.totalCardIfCredit === 0) {
        const [confirmed] = await this.confirmBookingsWithCredits(userId, [
          saved.bookingId,
        ]);
        return confirmed;
      }
      await this.prepareBookingsForCheckoutMode(
        userId,
        [saved.bookingId],
        true,
      );
    }

    // Load relations for the event
    const full = await this.findByIdWithRelations(saved.bookingId);

    this.logger.log(
      `Booking created: ${saved.bookingId} for user ${userId} with price ${full.price}`,
    );

    return full;
  }

  /**
   * Create bookings for multiple vehicles in a single checkout.
   * The platform booking fee is charged once per checkout (applied to the first booking),
   * and each vehicle has its own add-ons and category pricing.
   */
  async createBatch(
    userId: string,
    dto: CreateBatchBookingDto,
  ): Promise<Booking[]> {
    if (!dto.vehicles || dto.vehicles.length === 0) {
      throw new BadRequestException('At least one vehicle must be selected');
    }

    const uniqueVehicleIds = Array.from(
      new Set(dto.vehicles.map((v) => v.vehicleId)),
    );
    if (uniqueVehicleIds.length !== dto.vehicles.length) {
      throw new BadRequestException(
        'Duplicate vehicles cannot be booked in the same batch',
      );
    }

    const bookingTime = new Date(dto.bookingTime);
    if (bookingTime.getTime() - Date.now() < 48 * 60 * 60 * 1000 - 60000) {
      throw new BadRequestException(
        'Booking must be at least 48 hours in advance',
      );
    }
    await this.assertBookingDateNotBlocked(bookingTime);

    const vehicles = await this.vehicleRepo.find({
      where: { vehicleId: In(uniqueVehicleIds), ownerId: userId },
    });
    if (vehicles.length !== uniqueVehicleIds.length) {
      throw new BadRequestException(
        'One or more selected vehicles were not found or do not belong to you',
      );
    }
    const vehicleById = new Map(vehicles.map((v) => [v.vehicleId, v]));

    const dynamicFee = await this.getBookingFee();
    const promo = dto.useCredits
      ? null
      : await this.promotionsService.findBestActivePromotion(userId);
    const createdBookings: Booking[] = [];
    const visitId = dto.vehicles.length > 1 ? crypto.randomUUID() : null;
    const voucherSettings = this.vouchersService
      ? await this.vouchersService.getVoucherSettings()
      : null;

    if (dto.useCredits && voucherSettings) {
      if (dto.vehicles.length > voucherSettings.maxVehiclesPerVisit) {
        throw new BadRequestException(
          `Maximum ${voucherSettings.maxVehiclesPerVisit} vehicles can be booked per credit visit`,
        );
      }
    }
    const visitSlotMinutes =
      (voucherSettings?.slotMinutesPerVehicle ?? 60) * dto.vehicles.length;

    for (let i = 0; i < dto.vehicles.length; i++) {
      const item = dto.vehicles[i];
      const vehicle = vehicleById.get(item.vehicleId)!;

      const servicePriceOnly = await this.getBasePriceForCategory(
        vehicle.vehicleType,
      );
      let basePrice = servicePriceOnly;
      let addonsSnapshot: { addonId: string; name: string; price: string }[] =
        [];

      if (item.addonIds && item.addonIds.length > 0) {
        const addons = await this.addonRepo.find({
          where: { addonId: In(item.addonIds), isActive: true },
        });
        if (addons.length !== item.addonIds.length) {
          throw new BadRequestException(
            'One or more selected add-ons are invalid or inactive',
          );
        }
        addonsSnapshot = addons.map((a) => ({
          addonId: a.addonId,
          name: a.name,
          price: a.price,
        }));
        const addonsTotal = addons.reduce(
          (sum, a) => sum + parseFloat(a.price),
          0,
        );
        basePrice += addonsTotal;
      }

      // Charge the booking fee once per checkout (on the first booking in the batch)
      if (i === 0) {
        basePrice += dynamicFee;
      }

      let discountAmount = 0;
      let isFreeBooking = false;
      const originalPrice = basePrice;

      // Apply promotion to the first booking in the batch
      if (i === 0 && promo) {
        const result = await this.promotionsService.calculateDiscount(
          promo,
          userId,
          basePrice,
          servicePriceOnly,
        );
        discountAmount = result.discount;
        isFreeBooking = result.isFree;
      }

      const finalPrice = Math.max(0, basePrice - discountAmount);
      const bookingReference =
        'BKG-' + crypto.randomBytes(4).toString('hex').toUpperCase();

      const booking = this.bookingRepo.create({
        userId,
        bookingReference,
        vehicleId: item.vehicleId,
        serviceType: dto.serviceType ?? ServiceType.BASIC,
        bookingTime: new Date(dto.bookingTime),
        serviceAddress: dto.serviceAddress.trim(),
        servicePhone: dto.servicePhone ? dto.servicePhone.trim() : null,
        latitude: dto.latitude?.toString() ?? null,
        longitude: dto.longitude?.toString() ?? null,
        price: finalPrice.toFixed(2),
        addons: addonsSnapshot,
        agreedSafeSpace: dto.agreedSafeSpace,
        agreedDetailsCorrect: dto.agreedDetailsCorrect,
        status: BookingStatus.BOOKED,
        visitId,
        visitSlotMinutes,
        promotionId: i === 0 && promo ? promo.promotionId : null,
        originalPrice: i === 0 && promo ? originalPrice.toFixed(2) : null,
        discountAmount: i === 0 && promo ? discountAmount.toFixed(2) : null,
        addressLine1: dto.addressLine1 ?? null,
        addressLine2: dto.addressLine2 ?? null,
        addressLine3: dto.addressLine3 ?? null,
        postTown: dto.postTown ?? null,
        postcode: dto.postcode ?? null,
        uprn: dto.uprn ?? null,
        paymentStatus: PaymentStatus.PENDING,
      });

      const saved = await this.bookingRepo.save(booking);

      if (i === 0 && promo) {
        await this.promotionsService.recordRedemption(
          promo.promotionId,
          userId,
          saved.bookingId,
          discountAmount,
          isFreeBooking,
        );
      }

      const full = await this.findByIdWithRelations(saved.bookingId);
      createdBookings.push(full);
    }

    if (dto.useCredits && this.vouchersService) {
      const addonMap: Record<string, string[]> = {};
      for (const item of dto.vehicles) {
        addonMap[item.vehicleId] = item.addonIds ?? [];
      }
      const createdIds = createdBookings.map((b) => b.bookingId);
      const preview = await this.vouchersService.previewCheckout(userId, {
        vehicleIds: dto.vehicles.map((v) => v.vehicleId),
        addonIdsByVehicle: addonMap,
        bookingTime: bookingTime.toISOString(),
      });
      if (!preview.hasValidCredits) {
        await this.bookingRepo.delete({ bookingId: In(createdIds) });
        const blocked = preview.vehicles.find((v) => v.creditReasonBlocked);
        throw new BadRequestException(
          blocked?.creditReasonBlocked ??
            'No eligible voucher credits available for this batch booking',
        );
      }
      if (preview.totalCardIfCredit === 0) {
        return this.confirmBookingsWithCredits(userId, createdIds);
      }
      await this.prepareBookingsForCheckoutMode(userId, createdIds, true);
      return Promise.all(
        createdIds.map((id) => this.findByIdWithRelations(id)),
      );
    }

    return createdBookings;
  }

  async findAllByUser(userId: string): Promise<Booking[]> {
    return this.bookingRepo.find({
      where: { userId },
      relations: ['vehicle'],
      order: { bookingTime: 'DESC' },
    });
  }

  async findById(bookingId: string): Promise<Booking> {
    const booking = await this.bookingRepo.findOne({
      where: { bookingId },
      relations: ['vehicle'],
    });
    if (!booking) throw new NotFoundException('Booking not found');
    return booking;
  }

  async findByIdWithRelations(bookingId: string): Promise<Booking> {
    const booking = await this.bookingRepo.findOne({
      where: { bookingId },
      relations: ['vehicle', 'customer', 'promotion', 'payment', 'vendor'],
    });
    if (!booking) throw new NotFoundException('Booking not found');
    return booking;
  }

  async updateStatus(
    bookingId: string,
    userId: string,
    newStatus: BookingStatus,
    skipVoucherSettlement = false,
  ): Promise<Booking> {
    const booking = await this.verifyMyBooking(bookingId, userId);
    const allowed = TRANSITIONS[booking.status] ?? [];

    if (!allowed.includes(newStatus)) {
      throw new BadRequestException(
        `Cannot transition from "${booking.status}" to "${newStatus}"`,
      );
    }

    const previousStatus = booking.status;
    booking.status = newStatus;
    await this.bookingRepo.save(booking);

    if (
      !skipVoucherSettlement &&
      this.vouchersService &&
      this.dataSource &&
      booking.creditsUsed > 0 &&
      (newStatus === BookingStatus.COMPLETED ||
        newStatus === BookingStatus.CANCELLED)
    ) {
      await this.dataSource.transaction(async (manager) => {
        if (newStatus === BookingStatus.COMPLETED) {
          await this.vouchersService!.markCreditUsed(manager, booking);
        } else if (newStatus === BookingStatus.CANCELLED) {
          await this.vouchersService!.releaseReservedCredit(
            manager,
            booking,
            'Booking cancelled',
            userId,
          );
        }
      });
    }

    this.logger.log(
      `Booking ${bookingId} status changed from ${previousStatus} to ${newStatus} by user ${userId}`,
    );

    const full = await this.findByIdWithRelations(bookingId);
    this.events.emit(
      BookingStatusChangedEvent.EVENT_NAME,
      new BookingStatusChangedEvent(full, previousStatus),
    );

    return full;
  }

  async updatePaymentStatus(
    bookingId: string,
    newStatus: PaymentStatus,
  ): Promise<Booking> {
    const booking = await this.bookingRepo.findOne({ where: { bookingId } });
    if (!booking) throw new NotFoundException('Booking not found');

    const previousStatus = booking.paymentStatus;
    booking.paymentStatus = newStatus;
    await this.bookingRepo.save(booking);

    this.logger.log(
      `Booking ${bookingId} payment status updated from ${previousStatus} to ${newStatus}`,
    );

    const full = await this.findByIdWithRelations(bookingId);

    // If payment is now captured, emit BookingCreatedEvent
    if (
      newStatus === PaymentStatus.CAPTURED &&
      previousStatus !== PaymentStatus.CAPTURED
    ) {
      this.events.emit(
        BookingCreatedEvent.EVENT_NAME,
        new BookingCreatedEvent(full),
      );
    }

    return full;
  }

  async cancel(bookingId: string, userId: string): Promise<void> {
    // Verify the booking belongs to the user
    const booking = await this.verifyMyBooking(bookingId, userId);
    if (!booking) {
      throw new BadRequestException(
        'Booking not found or does not belong to you',
      );
    }

    if (this.vouchersService && this.dataSource && booking.creditsUsed > 0) {
      const settings = await this.vouchersService.getVoucherSettings();
      const cutoffMs = settings.cancelCutoffHours * 3600_000;
      const beforeCutoff =
        booking.bookingTime.getTime() - Date.now() >= cutoffMs;

      await this.dataSource.transaction(async (manager) => {
        if (beforeCutoff) {
          await this.vouchersService!.releaseReservedCredit(
            manager,
            booking,
            'Customer cancelled before cut-off',
            userId,
          );
        } else {
          await this.vouchersService!.forfeitReservedCredit(
            manager,
            booking,
            'Late customer cancellation (after cut-off)',
            userId,
          );
        }
      });
    }

    await this.updateStatus(bookingId, userId, BookingStatus.CANCELLED, true);

    this.logger.log(`Booking ${bookingId} cancelled by user ${userId}`);

    this.events.emit(
      BookingCancelledEvent.EVENT_NAME,
      new BookingCancelledEvent(booking),
    );
  }

  /**
   * Confirm 1 or more PENDING bookings purely with NEXA Care credits (£0 card).
   */
  async confirmBookingsWithCredits(
    userId: string,
    bookingIds: string[],
  ): Promise<Booking[]> {
    if (!this.vouchersService || !this.dataSource) {
      throw new BadRequestException('Voucher service is not available');
    }
    const uniqueIds = Array.from(new Set(bookingIds));
    if (uniqueIds.length === 0) {
      throw new BadRequestException('At least one bookingId is required');
    }

    const bookings = await Promise.all(
      uniqueIds.map((id) => this.verifyMyBooking(id, userId)),
    );

    const settings = await this.vouchersService.getVoucherSettings();
    if (bookings.length > settings.maxVehiclesPerVisit) {
      throw new BadRequestException(
        `Maximum ${settings.maxVehiclesPerVisit} vehicles allowed per credit visit`,
      );
    }

    const preview = await this.vouchersService.previewCheckout(userId, {
      vehicleIds: bookings.map((b) => b.vehicleId),
      addonIdsByVehicle: Object.fromEntries(
        bookings.map((b) => [
          b.vehicleId,
          (b.addons ?? []).map((a) => a.addonId),
        ]),
      ),
      bookingTime: bookings[0].bookingTime.toISOString(),
    });

    if (!preview.hasValidCredits) {
      const blocked = preview.vehicles.find((v) => v.creditReasonBlocked);
      throw new BadRequestException(
        blocked?.creditReasonBlocked ?? 'No eligible voucher credits available',
      );
    }
    if (preview.totalCardIfCredit > 0) {
      throw new BadRequestException(
        `Card payment of £${preview.totalCardIfCredit.toFixed(2)} is required for add-ons or tier upgrade`,
      );
    }

    const visitId =
      bookings.length > 1
        ? (bookings[0].visitId ?? crypto.randomUUID())
        : bookings[0].visitId;
    const visitSlotMinutes = settings.slotMinutesPerVehicle * bookings.length;

    await this.dataSource.transaction(async (manager) => {
      for (const b of bookings) {
        if (b.paymentStatus === PaymentStatus.CAPTURED) {
          throw new BadRequestException('Booking is already paid');
        }
        const vehicle = await manager.findOne(Vehicle, {
          where: { vehicleId: b.vehicleId },
        });
        if (!vehicle) throw new NotFoundException('Vehicle not found');

        const alloc = await this.vouchersService!.allocateAndReserveCredit(
          manager,
          {
            userId,
            vehicle,
            bookingId: b.bookingId,
            bookingTime: b.bookingTime,
          },
        );

        const grossWashValue = alloc.vehicleTierPrice;
        const payout = computeBookingPayout(grossWashValue);

        b.visitId = visitId ?? null;
        b.visitSlotMinutes = visitSlotMinutes;
        b.paymentMethod = BookingPaymentMethod.CREDIT;
        b.creditsUsed = 1;
        b.voucherId = alloc.voucher.voucherId;
        b.cardAmount = '0.00';
        b.voucherCreditValue = grossWashValue.toFixed(2);
        b.sizeTierDifferenceAmount = '0.00';
        b.price = '0.00';
        b.paymentStatus = PaymentStatus.CAPTURED;
        await manager.save(Booking, b);

        const existingPayment = await manager.findOne(Payment, {
          where: { bookingId: b.bookingId },
        });
        const payment =
          existingPayment ??
          manager.create(Payment, {
            bookingId: b.bookingId,
            stripePaymentIntentId: `voucher_credit_${b.bookingId}`,
            transactionReference:
              'TXN-' + crypto.randomBytes(4).toString('hex').toUpperCase(),
          });
        payment.amount = '0.00';
        payment.cardAmount = '0.00';
        payment.grossWashValue = grossWashValue.toFixed(2);
        payment.platformFee = payout.platformFee;
        payment.vendorPayout = payout.vendorPayout;
        payment.paymentMethod = BookingPaymentMethod.CREDIT;
        payment.status = PaymentStatus.CAPTURED;
        await manager.save(Payment, payment);
      }
    });

    const fullBookings = await Promise.all(
      uniqueIds.map((id) => this.findByIdWithRelations(id)),
    );
    for (const full of fullBookings) {
      this.events.emit(
        BookingCreatedEvent.EVENT_NAME,
        new BookingCreatedEvent(full),
      );
    }
    return fullBookings;
  }

  /**
   * Prepare PENDING bookings for either split (credit + card) or full card checkout
   * before creating a Stripe PaymentIntent.
   */
  async prepareBookingsForCheckoutMode(
    userId: string,
    bookingIds: string[],
    useCredits: boolean,
  ): Promise<Booking[]> {
    const uniqueIds = Array.from(new Set(bookingIds));
    const bookings = await Promise.all(
      uniqueIds.map((id) => this.verifyMyBooking(id, userId)),
    );

    if (!useCredits || !this.vouchersService) {
      const bookingFee = await this.getBookingFee();
      for (let i = 0; i < bookings.length; i++) {
        const b = bookings[i];
        const vehicle =
          b.vehicle ||
          (await this.vehicleRepo.findOne({
            where: { vehicleId: b.vehicleId },
          }));
        const baseServicePrice = await this.getBasePriceForCategory(
          vehicle?.vehicleType ?? 'small_car',
        );
        const addonsTotal = (b.addons ?? []).reduce(
          (sum, a) => sum + parseFloat(a.price),
          0,
        );
        const discount = b.discountAmount ? parseFloat(b.discountAmount) : 0;
        const fullPrice = Math.max(
          0,
          baseServicePrice +
            addonsTotal +
            (i === 0 ? bookingFee : 0) -
            discount,
        );
        b.paymentMethod = BookingPaymentMethod.CARD;
        b.creditsUsed = 0;
        b.voucherId = null;
        b.voucherCreditValue = '0.00';
        b.sizeTierDifferenceAmount = '0.00';
        b.cardAmount = fullPrice.toFixed(2);
        b.price = fullPrice.toFixed(2);
        await this.bookingRepo.save(b);
      }
      return bookings;
    }

    const preview = await this.vouchersService.previewCheckout(userId, {
      vehicleIds: bookings.map((b) => b.vehicleId),
      addonIdsByVehicle: Object.fromEntries(
        bookings.map((b) => [
          b.vehicleId,
          (b.addons ?? []).map((a) => a.addonId),
        ]),
      ),
      bookingTime: bookings[0].bookingTime.toISOString(),
    });

    if (!preview.hasValidCredits) {
      const blocked = preview.vehicles.find((v) => v.creditReasonBlocked);
      throw new BadRequestException(
        blocked?.creditReasonBlocked ?? 'No eligible voucher credits available',
      );
    }

    const settings = await this.vouchersService.getVoucherSettings();
    const visitId =
      bookings.length > 1
        ? (bookings[0].visitId ?? crypto.randomUUID())
        : bookings[0].visitId;
    const visitSlotMinutes = settings.slotMinutesPerVehicle * bookings.length;

    for (let i = 0; i < bookings.length; i++) {
      const b = bookings[i];
      const item = preview.vehicles[i];
      const coveredValue = Math.max(
        0,
        item.baseWashPrice - item.tierDifferenceAmount,
      );
      b.visitId = visitId ?? null;
      b.visitSlotMinutes = visitSlotMinutes;
      b.paymentMethod =
        item.cardAmountIfCredit > 0
          ? BookingPaymentMethod.SPLIT
          : BookingPaymentMethod.CREDIT;
      b.creditsUsed = 0; // Reserved atomically only once card payment captures
      b.voucherId = null;
      b.cardAmount = item.cardAmountIfCredit.toFixed(2);
      b.voucherCreditValue = coveredValue.toFixed(2);
      b.sizeTierDifferenceAmount = item.tierDifferenceAmount.toFixed(2);
      b.price = item.cardAmountIfCredit.toFixed(2);
      await this.bookingRepo.save(b);
    }

    return bookings;
  }

  /**
   * Called inside payment capture when a split/credit-pending Stripe checkout succeeds.
   */
  async finalizeSplitCreditReservation(bookingId: string): Promise<void> {
    if (!this.vouchersService || !this.dataSource) return;

    await this.dataSource.transaction(async (manager) => {
      const booking = await manager.findOne(Booking, {
        where: { bookingId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!booking) return;
      if (
        (booking.paymentMethod !== BookingPaymentMethod.SPLIT &&
          booking.paymentMethod !== BookingPaymentMethod.CREDIT) ||
        booking.creditsUsed > 0
      ) {
        return;
      }

      const vehicle = await manager.findOne(Vehicle, {
        where: { vehicleId: booking.vehicleId },
      });
      if (!vehicle) throw new NotFoundException('Vehicle not found');

      const alloc = await this.vouchersService!.allocateAndReserveCredit(
        manager,
        {
          userId: booking.userId,
          vehicle,
          bookingId: booking.bookingId,
          bookingTime: booking.bookingTime,
        },
      );

      booking.creditsUsed = 1;
      booking.voucherId = alloc.voucher.voucherId;
      await manager.save(Booking, booking);
    });
  }

  /**
   * Re-book a wash for a vehicle the customer has booked before, reusing the
   * prior vehicle, address, service and add-ons. Consent carries over (the
   * customer already agreed on the original booking). Price is recomputed from
   * the vehicle's current category and active add-ons.
   */
  async rebook(
    previousBookingId: string,
    userId: string,
    bookingTimeOrDto?: string | RebookDto,
  ): Promise<Booking> {
    const previous = await this.verifyMyBooking(previousBookingId, userId);
    const dto: RebookDto =
      typeof bookingTimeOrDto === 'string'
        ? { bookingTime: bookingTimeOrDto }
        : (bookingTimeOrDto ?? {});

    const when = dto.bookingTime
      ? new Date(dto.bookingTime)
      : new Date(Date.now() + 48 * 60 * 60 * 1000);

    return this.createRebookFromSource({
      targetUserId: userId,
      vehicleId: previous.vehicleId,
      serviceType: previous.serviceType,
      bookingTime: when,
      serviceAddress: dto.serviceAddress?.trim() || previous.serviceAddress,
      servicePhone:
        dto.servicePhone !== undefined
          ? dto.servicePhone.trim()
          : previous.servicePhone,
      latitude: previous.latitude ? parseFloat(previous.latitude) : null,
      longitude: previous.longitude ? parseFloat(previous.longitude) : null,
      addressLine1: previous.addressLine1,
      addressLine2: previous.addressLine2,
      addressLine3: previous.addressLine3,
      postTown: previous.postTown,
      postcode: previous.postcode,
      uprn: previous.uprn,
      addonIds:
        dto.addonIds ??
        (previous.addons ?? []).map((a) => a.addonId).filter(Boolean),
      fallbackAddons: previous.addons ?? [],
      agreedSafeSpace: previous.agreedSafeSpace,
      agreedDetailsCorrect: previous.agreedDetailsCorrect,
      enforce48Hours: true,
      enforceBlockedSlot: true,
      sendPaymentLink: false,
    });
  }

  /**
   * Admin: rebook on behalf of a customer using a previous booking as template.
   */
  async adminRebookFromBooking(
    previousBookingId: string,
    dto: AdminRebookDto,
  ): Promise<Booking> {
    const previous = await this.findByIdWithRelations(previousBookingId);
    const when = new Date(dto.bookingTime);

    return this.createRebookFromSource({
      targetUserId: previous.userId,
      vehicleId: dto.vehicleId ?? previous.vehicleId,
      serviceType: previous.serviceType,
      bookingTime: when,
      serviceAddress: dto.serviceAddress?.trim() || previous.serviceAddress,
      servicePhone:
        dto.servicePhone !== undefined
          ? dto.servicePhone.trim()
          : previous.servicePhone,
      latitude:
        dto.latitude !== undefined
          ? dto.latitude
          : previous.latitude
            ? parseFloat(previous.latitude)
            : null,
      longitude:
        dto.longitude !== undefined
          ? dto.longitude
          : previous.longitude
            ? parseFloat(previous.longitude)
            : null,
      addressLine1:
        dto.addressLine1 !== undefined
          ? dto.addressLine1
          : previous.addressLine1,
      addressLine2:
        dto.addressLine2 !== undefined
          ? dto.addressLine2
          : previous.addressLine2,
      addressLine3:
        dto.addressLine3 !== undefined
          ? dto.addressLine3
          : previous.addressLine3,
      postTown: dto.postTown !== undefined ? dto.postTown : previous.postTown,
      postcode: dto.postcode !== undefined ? dto.postcode : previous.postcode,
      uprn: dto.uprn !== undefined ? dto.uprn : previous.uprn,
      addonIds:
        dto.addonIds ??
        (previous.addons ?? []).map((a) => a.addonId).filter(Boolean),
      fallbackAddons: dto.addonIds ? [] : (previous.addons ?? []),
      agreedSafeSpace: true,
      agreedDetailsCorrect: true,
      enforce48Hours: false,
      enforceBlockedSlot: !dto.bypassBlockedCheck,
      sendPaymentLink: dto.sendPaymentLink !== false,
    });
  }

  /**
   * Admin: rebook/book on behalf of a customer from their profile, falling back to
   * their most recent booking for address/phone defaults when omitted.
   */
  async adminRebookForUser(
    userId: string,
    dto: AdminRebookDto,
  ): Promise<Booking> {
    const userBookings = await this.findAllByUser(userId);
    const latest = userBookings[0];

    const targetVehicleId = dto.vehicleId ?? latest?.vehicleId;
    if (!targetVehicleId) {
      throw new BadRequestException(
        'Please select a vehicle for this customer booking',
      );
    }

    const serviceAddress =
      dto.serviceAddress?.trim() || latest?.serviceAddress?.trim();
    if (!serviceAddress) {
      throw new BadRequestException(
        'Please provide a service address for this booking',
      );
    }

    return this.createRebookFromSource({
      targetUserId: userId,
      vehicleId: targetVehicleId,
      serviceType: latest?.serviceType ?? ServiceType.BASIC,
      bookingTime: new Date(dto.bookingTime),
      serviceAddress,
      servicePhone:
        dto.servicePhone !== undefined
          ? dto.servicePhone.trim()
          : (latest?.servicePhone ?? null),
      latitude:
        dto.latitude !== undefined
          ? dto.latitude
          : latest?.latitude
            ? parseFloat(latest.latitude)
            : null,
      longitude:
        dto.longitude !== undefined
          ? dto.longitude
          : latest?.longitude
            ? parseFloat(latest.longitude)
            : null,
      addressLine1:
        dto.addressLine1 !== undefined
          ? dto.addressLine1
          : (latest?.addressLine1 ?? null),
      addressLine2:
        dto.addressLine2 !== undefined
          ? dto.addressLine2
          : (latest?.addressLine2 ?? null),
      addressLine3:
        dto.addressLine3 !== undefined
          ? dto.addressLine3
          : (latest?.addressLine3 ?? null),
      postTown:
        dto.postTown !== undefined ? dto.postTown : (latest?.postTown ?? null),
      postcode:
        dto.postcode !== undefined ? dto.postcode : (latest?.postcode ?? null),
      uprn: dto.uprn !== undefined ? dto.uprn : (latest?.uprn ?? null),
      addonIds:
        dto.addonIds ??
        (latest?.addons ?? []).map((a) => a.addonId).filter(Boolean),
      fallbackAddons: dto.addonIds ? [] : (latest?.addons ?? []),
      agreedSafeSpace: true,
      agreedDetailsCorrect: true,
      enforce48Hours: false,
      enforceBlockedSlot: !dto.bypassBlockedCheck,
      sendPaymentLink: dto.sendPaymentLink !== false,
    });
  }

  private async createRebookFromSource(params: {
    targetUserId: string;
    vehicleId: string;
    serviceType: ServiceType;
    bookingTime: Date;
    serviceAddress: string;
    servicePhone: string | null;
    latitude: number | null;
    longitude: number | null;
    addressLine1: string | null;
    addressLine2: string | null;
    addressLine3: string | null;
    postTown: string | null;
    postcode: string | null;
    uprn: string | null;
    addonIds: string[];
    fallbackAddons: { addonId: string; name: string; price: string }[];
    agreedSafeSpace: boolean;
    agreedDetailsCorrect: boolean;
    enforce48Hours: boolean;
    enforceBlockedSlot: boolean;
    sendPaymentLink: boolean;
  }): Promise<Booking> {
    if (Number.isNaN(params.bookingTime.getTime())) {
      throw new BadRequestException('Invalid bookingTime');
    }

    if (
      params.enforce48Hours &&
      params.bookingTime.getTime() - Date.now() < 48 * 60 * 60 * 1000 - 60000
    ) {
      throw new BadRequestException(
        'Booking must be at least 48 hours in advance',
      );
    }

    if (params.enforceBlockedSlot) {
      await this.assertBookingDateNotBlocked(params.bookingTime);
    }

    const vehicle = await this.vehicleRepo.findOne({
      where: { vehicleId: params.vehicleId, ownerId: params.targetUserId },
    });
    if (!vehicle) {
      throw new BadRequestException(
        'The vehicle for this booking was not found for this customer',
      );
    }

    let addonsSnapshot: { addonId: string; name: string; price: string }[] = [];
    if (params.addonIds.length > 0 && this.addonRepo) {
      const activeAddons = await this.addonRepo.find({
        where: { addonId: In(params.addonIds), isActive: true },
      });
      addonsSnapshot = activeAddons.map((a) => ({
        addonId: a.addonId,
        name: a.name,
        price: a.price,
      }));
    } else if (params.fallbackAddons.length > 0 && params.addonIds.length > 0) {
      addonsSnapshot = params.fallbackAddons;
    }

    const addonsTotal = addonsSnapshot.reduce(
      (sum, a) => sum + parseFloat(a.price),
      0,
    );
    const servicePriceOnly = await this.getBasePriceForCategory(
      vehicle.vehicleType,
    );
    let basePrice = servicePriceOnly + addonsTotal;

    const dynamicFee = await this.getBookingFee();
    basePrice += dynamicFee;

    const promo = await this.promotionsService.findBestActivePromotion(
      params.targetUserId,
    );
    let discountAmount = 0;
    let isFreeBooking = false;
    const originalPrice = basePrice;

    if (promo) {
      const result = await this.promotionsService.calculateDiscount(
        promo,
        params.targetUserId,
        basePrice,
        servicePriceOnly,
      );
      discountAmount = result.discount;
      isFreeBooking = result.isFree;
    }

    const finalPrice = Math.max(0, basePrice - discountAmount);
    const bookingReference =
      'BKG-' + crypto.randomBytes(4).toString('hex').toUpperCase();

    const booking = this.bookingRepo.create({
      userId: params.targetUserId,
      bookingReference,
      vehicleId: params.vehicleId,
      serviceType: params.serviceType,
      bookingTime: params.bookingTime,
      serviceAddress: params.serviceAddress,
      servicePhone: params.servicePhone,
      latitude: params.latitude?.toString() ?? null,
      longitude: params.longitude?.toString() ?? null,
      addressLine1: params.addressLine1,
      addressLine2: params.addressLine2,
      addressLine3: params.addressLine3,
      postTown: params.postTown,
      postcode: params.postcode,
      uprn: params.uprn,
      price: finalPrice.toFixed(2),
      addons: addonsSnapshot,
      agreedSafeSpace: params.agreedSafeSpace,
      agreedDetailsCorrect: params.agreedDetailsCorrect,
      status: BookingStatus.BOOKED,
      promotionId: promo?.promotionId ?? null,
      originalPrice: promo ? originalPrice.toFixed(2) : null,
      discountAmount: promo ? discountAmount.toFixed(2) : null,
      paymentStatus: PaymentStatus.PENDING,
    });

    const saved = await this.bookingRepo.save(booking);

    if (promo) {
      await this.promotionsService.recordRedemption(
        promo.promotionId,
        params.targetUserId,
        saved.bookingId,
        discountAmount,
        isFreeBooking,
      );
    }

    const full = await this.findByIdWithRelations(saved.bookingId);
    if (params.sendPaymentLink) {
      this.events.emit(
        BookingPaymentLinkEvent.EVENT_NAME,
        new BookingPaymentLinkEvent(full),
      );
    }
    return full;
  }

  // Admin related booking methods
  async findAllForAdmin(): Promise<Booking[]> {
    return this.bookingRepo.find({
      relations: ['vehicle', 'customer', 'vendor'],
      order: { bookingTime: 'DESC' },
    });
  }

  async assignVendor(bookingId: string, vendorId: string): Promise<Booking> {
    const booking = await this.bookingRepo.findOne({ where: { bookingId } });
    if (!booking) throw new NotFoundException('Booking not found');

    const previousStatus = booking.status;
    booking.vendorId = vendorId;
    booking.status = BookingStatus.ASSIGNED;
    await this.bookingRepo.save(booking);

    const full = await this.findByIdWithRelations(bookingId);
    this.events.emit(
      BookingStatusChangedEvent.EVENT_NAME,
      new BookingStatusChangedEvent(full, previousStatus),
    );

    return full;
  }

  async findAllByVendor(
    vendorId: string,
    status?: BookingStatus,
  ): Promise<Booking[]> {
    return this.bookingRepo.find({
      where: status ? { vendorId, status } : { vendorId },
      relations: ['vehicle', 'customer', 'payment', 'vendor'],
      order: { bookingTime: 'DESC' },
    });
  }

  async verifyVendorBooking(
    bookingId: string,
    vendorUserId: string,
  ): Promise<Booking> {
    const booking = await this.findByIdWithRelations(bookingId);
    if (booking.vendorId !== vendorUserId) {
      throw new ForbiddenException('This booking is not assigned to you');
    }
    return booking;
  }

  async vendorAcceptBooking(
    bookingId: string,
    vendorUserId: string,
  ): Promise<Booking> {
    const booking = await this.verifyVendorBooking(bookingId, vendorUserId);
    if (
      booking.status !== BookingStatus.ASSIGNED &&
      booking.status !== BookingStatus.BOOKED
    ) {
      throw new BadRequestException(
        `Cannot accept booking from status "${booking.status}"`,
      );
    }
    const previousStatus = booking.status;
    booking.status = BookingStatus.ACCEPTED;
    await this.bookingRepo.save(booking);

    const full = await this.findByIdWithRelations(bookingId);
    this.events.emit(
      BookingStatusChangedEvent.EVENT_NAME,
      new BookingStatusChangedEvent(full, previousStatus),
    );
    return full;
  }

  async vendorDeclineBooking(
    bookingId: string,
    vendorUserId: string,
  ): Promise<Booking> {
    const booking = await this.verifyVendorBooking(bookingId, vendorUserId);
    if (
      booking.status !== BookingStatus.ASSIGNED &&
      booking.status !== BookingStatus.ACCEPTED
    ) {
      throw new BadRequestException(
        `Cannot decline booking from status "${booking.status}"`,
      );
    }
    const previousStatus = booking.status;
    booking.vendorId = null;
    booking.status = BookingStatus.BOOKED;
    await this.bookingRepo.save(booking);

    const full = await this.findByIdWithRelations(bookingId);
    this.events.emit(
      BookingStatusChangedEvent.EVENT_NAME,
      new BookingStatusChangedEvent(full, previousStatus),
    );
    return full;
  }

  async vendorStartBooking(
    bookingId: string,
    vendorUserId: string,
  ): Promise<Booking> {
    const booking = await this.verifyVendorBooking(bookingId, vendorUserId);
    if (booking.status !== BookingStatus.ACCEPTED) {
      throw new BadRequestException(
        `Cannot start booking from status "${booking.status}"`,
      );
    }
    const previousStatus = booking.status;
    booking.status = BookingStatus.IN_PROGRESS;
    await this.bookingRepo.save(booking);

    const full = await this.findByIdWithRelations(bookingId);
    this.events.emit(
      BookingStatusChangedEvent.EVENT_NAME,
      new BookingStatusChangedEvent(full, previousStatus),
    );
    return full;
  }

  async vendorConfirmCompletion(
    bookingId: string,
    vendorUserId: string,
    notes?: string,
  ): Promise<Booking> {
    const booking = await this.verifyVendorBooking(bookingId, vendorUserId);
    if (booking.status === BookingStatus.CANCELLED) {
      throw new BadRequestException('Cannot complete a cancelled booking');
    }
    if (
      booking.status === BookingStatus.COMPLETED &&
      booking.vendorConfirmedAt
    ) {
      throw new BadRequestException(
        'Booking completion has already been confirmed',
      );
    }
    if (
      booking.status !== BookingStatus.ASSIGNED &&
      booking.status !== BookingStatus.ACCEPTED &&
      booking.status !== BookingStatus.IN_PROGRESS
    ) {
      throw new BadRequestException(
        `Cannot confirm completion from status "${booking.status}"`,
      );
    }

    const previousStatus = booking.status;
    booking.status = BookingStatus.COMPLETED;
    booking.vendorConfirmedAt = new Date();
    booking.vendorConfirmedBy = vendorUserId;
    booking.vendorCompletionNotes = notes?.trim() || null;
    await this.bookingRepo.save(booking);

    if (this.vouchersService && this.dataSource && booking.creditsUsed > 0) {
      await this.dataSource.transaction(async (manager) => {
        await this.vouchersService!.markCreditUsed(manager, booking);
      });
    }

    this.logger.log(
      `Booking ${bookingId} completion confirmed by vendor ${vendorUserId}`,
    );

    const full = await this.findByIdWithRelations(bookingId);
    this.events.emit(
      BookingStatusChangedEvent.EVENT_NAME,
      new BookingStatusChangedEvent(full, previousStatus),
    );
    return full;
  }

  async acceptBooking(bookingId: string, userId: string): Promise<Booking> {
    return await this.updateStatus(bookingId, userId, BookingStatus.ACCEPTED);
  }

  async inProgressBooking(bookingId: string, userId: string): Promise<Booking> {
    return await this.updateStatus(
      bookingId,
      userId,
      BookingStatus.IN_PROGRESS,
    );
  }

  async completeBooking(bookingId: string, userId: string): Promise<Booking> {
    return await this.updateStatus(bookingId, userId, BookingStatus.COMPLETED);
  }

  async adminUpdateStatus(
    bookingId: string,
    newStatus: BookingStatus,
  ): Promise<Booking> {
    const booking = await this.bookingRepo.findOne({ where: { bookingId } });
    if (!booking) throw new NotFoundException('Booking not found');

    if (
      newStatus === BookingStatus.COMPLETED &&
      (!booking.vendorId || !booking.vendorConfirmedAt)
    ) {
      throw new BadRequestException(
        'Booking cannot be marked complete until the assigned vendor confirms completion.',
      );
    }

    const previousStatus = booking.status;
    booking.status = newStatus;
    await this.bookingRepo.save(booking);

    if (
      this.vouchersService &&
      this.dataSource &&
      booking.creditsUsed > 0 &&
      (newStatus === BookingStatus.COMPLETED ||
        newStatus === BookingStatus.CANCELLED)
    ) {
      await this.dataSource.transaction(async (manager) => {
        if (newStatus === BookingStatus.COMPLETED) {
          await this.vouchersService!.markCreditUsed(manager, booking);
        } else if (newStatus === BookingStatus.CANCELLED) {
          await this.vouchersService!.releaseReservedCredit(
            manager,
            booking,
            'Cancelled by detailer or admin',
          );
        }
      });
    }

    this.logger.log(
      `Booking ${bookingId} status changed from ${previousStatus} to ${newStatus} by admin`,
    );

    const full = await this.findByIdWithRelations(bookingId);
    this.events.emit(
      BookingStatusChangedEvent.EVENT_NAME,
      new BookingStatusChangedEvent(full, previousStatus),
    );

    return full;
  }

  toResponse(booking: Booking): BookingResponse {
    const v = booking.vehicle;
    const cust = booking.customer;
    const vend = booking.vendor;
    return {
      bookingId: booking.bookingId,
      bookingReference: booking.bookingReference,
      vehicleId: booking.vehicleId,
      vehicleSummary: v
        ? `${v.make} ${v.model} (${v.registrationNumber})`
        : booking.vehicleId,
      serviceType: booking.serviceType,
      bookingTime: booking.bookingTime.toISOString(),
      serviceAddress: booking.serviceAddress,
      latitude: booking.latitude ? parseFloat(booking.latitude) : undefined,
      longitude: booking.longitude ? parseFloat(booking.longitude) : undefined,
      price: booking.price,
      status: booking.status,
      paymentStatus: booking.paymentStatus,
      createdAt: booking.createdOn.toISOString(),
      servicePhone: booking.servicePhone ?? undefined,
      addons: booking.addons || [],
      originalPrice: booking.originalPrice ?? undefined,
      discountAmount: booking.discountAmount ?? undefined,
      promotionTitle: booking.promotion?.title ?? undefined,
      addressLine1: booking.addressLine1 ?? undefined,
      addressLine2: booking.addressLine2 ?? undefined,
      addressLine3: booking.addressLine3 ?? undefined,
      postTown: booking.postTown ?? undefined,
      postcode: booking.postcode ?? undefined,
      uprn: booking.uprn ?? undefined,
      vendorId: booking.vendorId ?? null,
      vendorName: vend
        ? `${vend.firstName} ${vend.lastName}`.trim() || vend.displayName
        : undefined,
      vendorConfirmedAt: booking.vendorConfirmedAt
        ? booking.vendorConfirmedAt.toISOString()
        : null,
      vendorConfirmedBy: booking.vendorConfirmedBy ?? null,
      vendorCompletionNotes: booking.vendorCompletionNotes ?? null,
      customerName: cust
        ? `${cust.firstName} ${cust.lastName}`.trim() || cust.displayName
        : undefined,
      customerEmail: cust?.email ?? undefined,
      customerPhone: cust?.phoneNumber ?? undefined,
      stripePaymentIntentId:
        booking.payment?.stripePaymentIntentId ?? undefined,
      visitId: booking.visitId ?? null,
      visitSlotMinutes: booking.visitSlotMinutes ?? null,
      paymentMethod: booking.paymentMethod ?? BookingPaymentMethod.CARD,
      creditsUsed: booking.creditsUsed ?? 0,
      cardAmount: booking.cardAmount ?? booking.price,
      voucherCreditValue: booking.voucherCreditValue ?? '0.00',
      sizeTierDifferenceAmount: booking.sizeTierDifferenceAmount ?? '0.00',
      voucherId: booking.voucherId ?? null,
    };
  }

  async verifyMyVehicle(dto: CreateBookingDto, userId: string) {
    return await this.vehicleRepo.findOne({
      where: { vehicleId: dto.vehicleId, ownerId: userId },
    });
  }

  async verifyMyBooking(bookingId: string, userId: string) {
    const booking = await this.bookingRepo.findOne({
      where: { bookingId, userId },
      relations: ['customer', 'vehicle'],
    });

    if (!booking) {
      throw new NotFoundException('Booking not found');
    }
    if (booking.userId !== userId) {
      throw new ForbiddenException('You do not own this booking');
    }
    return booking;
  }

  async createReview(
    bookingId: string,
    userId: string,
    dto: CreateReviewDto,
  ): Promise<Review> {
    const booking = await this.verifyMyBooking(bookingId, userId);

    if (booking.status !== BookingStatus.COMPLETED) {
      throw new BadRequestException('You can only review completed bookings');
    }

    const existing = await this.reviewRepo.findOne({ where: { bookingId } });
    if (existing) {
      throw new BadRequestException('This booking has already been reviewed');
    }

    if (!booking.vendorId) {
      throw new BadRequestException('No vendor was assigned to this booking');
    }

    const review = this.reviewRepo.create({
      bookingId,
      userId,
      vendorId: booking.vendorId,
      rating: dto.rating,
      comment: dto.comment?.trim() || null,
    });

    return await this.reviewRepo.save(review);
  }

  async updateCustomerBooking(
    bookingId: string,
    userId: string,
    dto: UpdateCustomerBookingDto,
  ): Promise<Booking> {
    const booking = await this.verifyMyBooking(bookingId, userId);

    if (
      booking.status === BookingStatus.COMPLETED ||
      booking.status === BookingStatus.CANCELLED
    ) {
      throw new BadRequestException(
        'Cannot edit a completed or cancelled booking',
      );
    }

    if (dto.bookingTime) {
      const newBookingTime = new Date(dto.bookingTime);
      if (newBookingTime.getTime() - Date.now() < 48 * 60 * 60 * 1000 - 60000) {
        throw new BadRequestException(
          'Booking must be at least 48 hours in advance',
        );
      }
      // Only check when moving to a different day or time slot, so customers can still edit
      // other details of a booking whose day/slot was blocked after it was placed.
      if (
        toBusinessDateKey(newBookingTime) !==
          toBusinessDateKey(booking.bookingTime) ||
        toBusinessHour(newBookingTime) !== toBusinessHour(booking.bookingTime)
      ) {
        await this.assertBookingDateNotBlocked(newBookingTime);
      }
      if (
        this.vouchersService &&
        this.dataSource &&
        booking.creditsUsed > 0 &&
        booking.vehicle
      ) {
        const settings = await this.vouchersService.getVoucherSettings();
        const pace = await this.vouchersService.evaluateVehiclePaceEligibility(
          this.dataSource.manager,
          booking.vehicle,
          newBookingTime,
          settings.paceLimitDays,
          booking.bookingId,
        );
        if (!pace.eligible) {
          throw new BadRequestException(
            pace.blockingReason ?? 'Rescheduled date violates pace limit',
          );
        }
      }
      booking.bookingTime = newBookingTime;
    }

    if (dto.serviceAddress !== undefined)
      booking.serviceAddress = dto.serviceAddress.trim();
    if (dto.servicePhone !== undefined)
      booking.servicePhone = dto.servicePhone ? dto.servicePhone.trim() : null;
    if (dto.latitude !== undefined)
      booking.latitude = dto.latitude?.toString() ?? null;
    if (dto.longitude !== undefined)
      booking.longitude = dto.longitude?.toString() ?? null;
    if (dto.addressLine1 !== undefined)
      booking.addressLine1 = dto.addressLine1 ?? null;
    if (dto.addressLine2 !== undefined)
      booking.addressLine2 = dto.addressLine2 ?? null;
    if (dto.addressLine3 !== undefined)
      booking.addressLine3 = dto.addressLine3 ?? null;
    if (dto.postTown !== undefined) booking.postTown = dto.postTown ?? null;
    if (dto.postcode !== undefined) booking.postcode = dto.postcode ?? null;
    if (dto.uprn !== undefined) booking.uprn = dto.uprn ?? null;

    return await this.bookingRepo.save(booking);
  }

  async adminUpdateBooking(
    bookingId: string,
    dto: AdminUpdateBookingDto,
  ): Promise<Booking> {
    const booking = await this.findByIdWithRelations(bookingId);

    if (
      booking.status === BookingStatus.COMPLETED ||
      booking.status === BookingStatus.CANCELLED
    ) {
      throw new BadRequestException(
        'Cannot edit a completed or cancelled booking',
      );
    }

    if (dto.bookingTime) {
      booking.bookingTime = new Date(dto.bookingTime);
    }

    if (dto.serviceAddress !== undefined)
      booking.serviceAddress = dto.serviceAddress.trim();
    if (dto.servicePhone !== undefined)
      booking.servicePhone = dto.servicePhone ? dto.servicePhone.trim() : null;
    if (dto.latitude !== undefined)
      booking.latitude = dto.latitude?.toString() ?? null;
    if (dto.longitude !== undefined)
      booking.longitude = dto.longitude?.toString() ?? null;
    if (dto.addressLine1 !== undefined)
      booking.addressLine1 = dto.addressLine1 ?? null;
    if (dto.addressLine2 !== undefined)
      booking.addressLine2 = dto.addressLine2 ?? null;
    if (dto.addressLine3 !== undefined)
      booking.addressLine3 = dto.addressLine3 ?? null;
    if (dto.postTown !== undefined) booking.postTown = dto.postTown ?? null;
    if (dto.postcode !== undefined) booking.postcode = dto.postcode ?? null;
    if (dto.uprn !== undefined) booking.uprn = dto.uprn ?? null;

    if (dto.addonIds !== undefined) {
      let addonsSnapshot: { addonId: string; name: string; price: string }[] =
        [];
      let addonsTotal = 0;

      if (dto.addonIds.length > 0) {
        const addons = await this.addonRepo.find({
          where: { addonId: In(dto.addonIds), isActive: true },
        });
        addonsSnapshot = addons.map((a) => ({
          addonId: a.addonId,
          name: a.name,
          price: a.price,
        }));
        addonsTotal = addons.reduce((sum, a) => sum + parseFloat(a.price), 0);
      }

      booking.addons = addonsSnapshot;

      // Recalculate price: base price + addons + booking fee - discount
      const vehicle =
        booking.vehicle ||
        (await this.vehicleRepo.findOne({
          where: { vehicleId: booking.vehicleId },
        }));
      const baseServicePrice = await this.getBasePriceForCategory(
        vehicle?.vehicleType ?? 'small_car',
      );
      const bookingFee = await this.getBookingFee();
      const discount = booking.discountAmount
        ? parseFloat(booking.discountAmount)
        : 0;
      const newPrice = Math.max(
        0,
        baseServicePrice + addonsTotal + bookingFee - discount,
      );
      booking.price = newPrice.toFixed(2);
    }

    return await this.bookingRepo.save(booking);
  }
}
