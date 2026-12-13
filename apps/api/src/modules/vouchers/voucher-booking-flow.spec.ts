import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import {
  BookingPaymentMethod,
  BookingStatus,
  PaymentStatus,
} from '@nexa/shared';
import { DataSource } from 'typeorm';
import {
  Booking,
  Payment,
  Review,
  ServiceAddon,
  Vehicle,
} from '../../database/entities';
import { BookingsService } from '../bookings/bookings.service';
import { PromotionsService } from '../promotions/promotions.service';
import { SettingsService } from '../settings/settings.service';
import { VouchersService } from './vouchers.service';

describe('NEXA Care Voucher Booking & Payment Flow', () => {
  let bookingsService: BookingsService;
  let bookingRepo: any;
  let vehicleRepo: any;
  let addonRepo: any;
  let dataSource: any;
  let vouchersService: any;
  let paymentRepo: any;

  beforeEach(async () => {
    bookingRepo = {
      create: jest.fn((x) => ({
        ...x,
        bookingId: x.bookingId || 'b-1',
        createdOn: new Date(),
      })),
      save: jest.fn(async (x) => x),
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn(),
      delete: jest.fn(),
    };
    vehicleRepo = { find: jest.fn(), findOne: jest.fn() };
    addonRepo = { find: jest.fn().mockResolvedValue([]) };
    paymentRepo = {
      findOne: jest.fn(),
      create: jest.fn((x) => x),
      save: jest.fn(async (x) => x),
    };
    vouchersService = {
      getVoucherSettings: jest.fn().mockResolvedValue({
        paceLimitDays: 28,
        cancelCutoffHours: 24,
        maxVehiclesPerVisit: 2,
        slotMinutesPerVehicle: 60,
      }),
      previewCheckout: jest.fn(),
      allocateAndReserveCredit: jest.fn(),
      releaseReservedCredit: jest.fn().mockResolvedValue(true),
      forfeitReservedCredit: jest.fn().mockResolvedValue(true),
      markCreditUsed: jest.fn(),
      evaluateVehiclePaceEligibility: jest.fn(),
      isStandardTier: jest.fn().mockReturnValue(true),
    };
    dataSource = {
      manager: {},
      transaction: jest.fn(async (cb: any) =>
        cb({
          findOne: jest.fn(async (cls: any) => {
            if (cls === Vehicle) {
              return {
                vehicleId: 'veh-1',
                ownerId: 'u-1',
                vehicleType: 'small_car',
              };
            }
            return null;
          }),
          create: (_cls: any, data: any) => data,
          save: async (_cls: any, entity: any) => entity,
        }),
      ),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BookingsService,
        { provide: getRepositoryToken(Booking), useValue: bookingRepo },
        { provide: getRepositoryToken(Vehicle), useValue: vehicleRepo },
        { provide: getRepositoryToken(ServiceAddon), useValue: addonRepo },
        {
          provide: getRepositoryToken(Review),
          useValue: { findOne: jest.fn() },
        },
        { provide: getRepositoryToken(Payment), useValue: paymentRepo },
        { provide: EventEmitter2, useValue: { emit: jest.fn() } },
        {
          provide: SettingsService,
          useValue: { findOne: jest.fn().mockResolvedValue(null) },
        },
        {
          provide: PromotionsService,
          useValue: {
            findBestActivePromotion: jest.fn().mockResolvedValue(null),
          },
        },
        { provide: DataSource, useValue: dataSource },
        { provide: VouchersService, useValue: vouchersService },
      ],
    }).compile();

    bookingsService = module.get<BookingsService>(BookingsService);
  });

  it('confirms a credit-only wash with £0 card charge and full detailer payout (85% of £40 = £34.00)', async () => {
    const bookingObj: any = {
      bookingId: 'b-credit-1',
      bookingReference: 'BKG-1111',
      userId: 'u-1',
      vehicleId: 'veh-1',
      bookingTime: new Date(Date.now() + 72 * 3600_000),
      addons: [],
      price: '40.00',
      status: BookingStatus.BOOKED,
      paymentStatus: PaymentStatus.PENDING,
      createdOn: new Date(),
    };
    bookingRepo.findOne.mockResolvedValue(bookingObj);
    vouchersService.previewCheckout.mockResolvedValue({
      hasValidCredits: true,
      totalAvailableCredits: 6,
      totalCardIfCredit: 0,
      creditsRequired: 1,
      vehicles: [
        {
          vehicleId: 'veh-1',
          baseWashPrice: 40,
          addonsTotal: 0,
          creditApplicable: true,
          tierDifferenceAmount: 0,
          cardAmountIfCredit: 0,
          requiresCustomInvoice: false,
        },
      ],
    });
    vouchersService.allocateAndReserveCredit.mockResolvedValue({
      voucher: { voucherId: 'v-1' },
      vehicleTierPrice: 40,
      voucherTierPrice: 40,
      tierDifferenceAmount: 0,
      voucherCreditValue: 40,
    });

    const savedPayments: any[] = [];
    dataSource.transaction.mockImplementation(async (cb: any) =>
      cb({
        findOne: async (cls: any) =>
          cls === Vehicle
            ? { vehicleId: 'veh-1', ownerId: 'u-1', vehicleType: 'small_car' }
            : null,
        create: (_cls: any, data: any) => data,
        save: async (cls: any, entity: any) => {
          if (cls === Payment) savedPayments.push(entity);
          return entity;
        },
      }),
    );

    const [confirmed] = await bookingsService.confirmBookingsWithCredits(
      'u-1',
      ['b-credit-1'],
    );

    expect(confirmed.paymentMethod).toBe(BookingPaymentMethod.CREDIT);
    expect(confirmed.creditsUsed).toBe(1);
    expect(confirmed.price).toBe('0.00');
    expect(confirmed.paymentStatus).toBe(PaymentStatus.CAPTURED);
    expect(savedPayments[0]).toMatchObject({
      amount: '0.00',
      grossWashValue: '40.00',
      platformFee: '6.00',
      vendorPayout: '34.00',
    });
  });

  it('releases credit on cancellation before 24h cut-off and forfeits after cut-off', async () => {
    const farFuture = new Date(Date.now() + 72 * 3600_000);
    const soon = new Date(Date.now() + 4 * 3600_000);

    const bookingBeforeCutoff: any = {
      bookingId: 'b-early',
      userId: 'u-1',
      vehicleId: 'veh-1',
      voucherId: 'v-1',
      creditsUsed: 1,
      bookingTime: farFuture,
      status: BookingStatus.BOOKED,
      createdOn: new Date(),
    };
    bookingRepo.findOne.mockResolvedValue(bookingBeforeCutoff);
    await bookingsService.cancel('b-early', 'u-1');
    expect(vouchersService.releaseReservedCredit).toHaveBeenCalled();

    const bookingLate: any = {
      bookingId: 'b-late',
      userId: 'u-1',
      vehicleId: 'veh-1',
      voucherId: 'v-1',
      creditsUsed: 1,
      bookingTime: soon,
      status: BookingStatus.BOOKED,
      createdOn: new Date(),
    };
    bookingRepo.findOne.mockResolvedValue(bookingLate);
    await bookingsService.cancel('b-late', 'u-1');
    expect(vouchersService.forfeitReservedCredit).toHaveBeenCalled();
  });

  it('releases only the cancelled vehicle credit when cancelling one of two same-day bookings', async () => {
    const farFuture = new Date(Date.now() + 72 * 3600_000);
    const bookingOne: any = {
      bookingId: 'b-same-1',
      visitId: 'visit-1',
      userId: 'u-1',
      vehicleId: 'veh-1',
      voucherId: 'v-1',
      creditsUsed: 1,
      bookingTime: farFuture,
      status: BookingStatus.BOOKED,
      createdOn: new Date(),
    };
    bookingRepo.findOne.mockResolvedValue(bookingOne);

    await bookingsService.cancel('b-same-1', 'u-1');
    expect(vouchersService.releaseReservedCredit).toHaveBeenCalledTimes(1);
    expect(
      vouchersService.releaseReservedCredit.mock.calls[0][1].bookingId,
    ).toBe('b-same-1');
  });
});
