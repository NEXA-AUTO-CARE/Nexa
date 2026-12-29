import {
  BadRequestException,
  ConflictException,
  HttpException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import {
  BookingPaymentMethod,
  BookingStatus,
  CreditLedgerEvent,
  PartnerType,
  VOUCHER_CODE_ALPHABET,
  VoucherStatus,
} from '@nexa/shared';
import { DataSource } from 'typeorm';
import { AuditTrailService } from '../../common/audit/audit-trail.service';
import {
  Booking,
  CreditLedgerEntry,
  Partner,
  ServiceAddon,
  User,
  Vehicle,
  Voucher,
  VoucherBatch,
} from '../../database/entities';
import { SettingsService } from '../settings/settings.service';
import {
  VouchersService,
  addMonthsUtc,
  generateRandomCode,
  normalizeVoucherCode,
} from './vouchers.service';

describe('VouchersService', () => {
  let service: VouchersService;
  let partnerRepo: any;
  let batchRepo: any;
  let voucherRepo: any;
  let ledgerRepo: any;
  let userRepo: any;
  let vehicleRepo: any;
  let bookingRepo: any;
  let addonRepo: any;
  let dataSource: any;
  let settingsService: any;
  let auditTrail: any;
  let events: any;

  beforeEach(async () => {
    partnerRepo = {
      find: jest.fn(),
      findOne: jest.fn(),
      create: jest.fn((x) => x),
      save: jest.fn(async (x) => x),
    };
    batchRepo = {
      find: jest.fn(),
      findOne: jest.fn(),
      create: jest.fn((x) => x),
      save: jest.fn(async (x) => x),
    };
    voucherRepo = {
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn(),
      create: jest.fn((x) => x),
      save: jest.fn(async (x) => x),
      createQueryBuilder: jest.fn(),
    };
    ledgerRepo = {
      find: jest.fn().mockResolvedValue([]),
      create: jest.fn((x) => x),
      save: jest.fn(async (x) => x),
    };
    userRepo = { findOne: jest.fn(), save: jest.fn(async (x) => x) };
    vehicleRepo = { find: jest.fn().mockResolvedValue([]), findOne: jest.fn() };
    bookingRepo = { find: jest.fn().mockResolvedValue([]), findOne: jest.fn() };
    addonRepo = { find: jest.fn().mockResolvedValue([]) };
    settingsService = { findOne: jest.fn().mockResolvedValue(null) };
    auditTrail = { record: jest.fn() };
    events = { emit: jest.fn() };

    dataSource = {
      manager: {
        createQueryBuilder: jest.fn(),
      },
      transaction: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        VouchersService,
        { provide: getRepositoryToken(Partner), useValue: partnerRepo },
        { provide: getRepositoryToken(VoucherBatch), useValue: batchRepo },
        { provide: getRepositoryToken(Voucher), useValue: voucherRepo },
        {
          provide: getRepositoryToken(CreditLedgerEntry),
          useValue: ledgerRepo,
        },
        { provide: getRepositoryToken(User), useValue: userRepo },
        { provide: getRepositoryToken(Vehicle), useValue: vehicleRepo },
        { provide: getRepositoryToken(Booking), useValue: bookingRepo },
        { provide: getRepositoryToken(ServiceAddon), useValue: addonRepo },
        { provide: DataSource, useValue: dataSource },
        { provide: SettingsService, useValue: settingsService },
        { provide: AuditTrailService, useValue: auditTrail },
        { provide: EventEmitter2, useValue: events },
      ],
    }).compile();

    service = module.get<VouchersService>(VouchersService);
  });

  describe('code generation and date helpers', () => {
    it('generates >= 8-char codes using only unambiguous characters', () => {
      for (let i = 0; i < 50; i++) {
        const code = generateRandomCode(8);
        const normalized = normalizeVoucherCode(code);
        expect(normalized).toHaveLength(8);
        for (const ch of normalized) {
          expect(VOUCHER_CODE_ALPHABET).toContain(ch);
          expect(['0', 'O', '1', 'I', 'L']).not.toContain(ch);
        }
      }
    });

    it('adds 9 calendar months cleanly across month boundaries', () => {
      const start = new Date('2026-05-31T10:00:00.000Z');
      const end = addMonthsUtc(start, 9);
      expect(end.getUTCFullYear()).toBe(2027);
      expect(end.getUTCMonth()).toBe(1); // Feb
      expect(end.getUTCDate()).toBe(28);
    });
  });

  describe('redeemVoucher', () => {
    it('redeems a valid issued code, grants 6 credits, sets 9-month expiry, and records consent', async () => {
      const voucher: any = {
        voucherId: 'v-1',
        code: 'ABCD-2345',
        batchId: 'b-1',
        partnerId: 'p-1',
        sizeTier: 'small_car',
        creditsTotal: 6,
        status: VoucherStatus.ISSUED,
        activatedByUserId: null,
        activatedAt: null,
        expiresAt: null,
        createdOn: new Date(),
      };
      const customer: any = {
        userId: 'u-1',
        displayName: 'Jane Doe',
        partnerConsent: false,
        partnerConsentAt: null,
        referredPartnerId: null,
      };
      const savedLedger: any[] = [];

      dataSource.transaction.mockImplementation(async (cb: any) => {
        const manager = {
          createQueryBuilder: () => ({
            setLock: () => ({
              where: () => ({
                getOne: async () => voucher,
              }),
            }),
          }),
          findOne: async () => customer,
          create: (_cls: any, data: any) => data,
          save: async (cls: any, entity: any) => {
            if (cls === CreditLedgerEntry) {
              savedLedger.push(entity);
            }
            return entity;
          },
        };
        return cb(manager);
      });

      voucherRepo.find.mockResolvedValue([voucher]);
      ledgerRepo.find.mockResolvedValue([
        {
          entryId: 'e-1',
          voucherId: 'v-1',
          userId: 'u-1',
          event: CreditLedgerEvent.GRANTED,
          amount: 6,
          createdOn: new Date(),
        },
      ]);

      const res = await service.redeemVoucher(
        'u-1',
        { code: 'abcd2345', partnerConsent: true },
        '127.0.0.1',
      );

      expect(res.creditsAdded).toBe(6);
      expect(res.totalAvailableCredits).toBe(6);
      expect(voucher.status).toBe(VoucherStatus.ACTIVATED);
      expect(voucher.activatedByUserId).toBe('u-1');
      expect(customer.partnerConsent).toBe(true);
      expect(customer.referredPartnerId).toBe('p-1');
      expect(savedLedger[0]).toMatchObject({
        event: CreditLedgerEvent.GRANTED,
        amount: 6,
      });
      expect(events.emit).toHaveBeenCalled();
    });

    it('rejects a second account attempting to redeem an already activated code', async () => {
      const usedVoucher: any = {
        voucherId: 'v-1',
        code: 'ABCD-2345',
        status: VoucherStatus.ACTIVATED,
        activatedByUserId: 'u-1',
      };
      dataSource.transaction.mockImplementation(async (cb: any) => {
        const manager = {
          createQueryBuilder: () => ({
            setLock: () => ({
              where: () => ({
                getOne: async () => usedVoucher,
              }),
            }),
          }),
        };
        return cb(manager);
      });

      await expect(
        service.redeemVoucher(
          'u-2',
          { code: 'ABCD-2345', partnerConsent: false },
          '10.0.0.2',
        ),
      ).rejects.toThrow(ConflictException);
    });

    it('rate limits after 5 repeated failed attempts', async () => {
      dataSource.transaction.mockImplementation(async (cb: any) => {
        const manager = {
          createQueryBuilder: () => ({
            setLock: () => ({
              where: () => ({
                getOne: async () => null,
              }),
            }),
          }),
        };
        return cb(manager);
      });

      for (let i = 0; i < 5; i++) {
        await expect(
          service.redeemVoucher(
            'u-brute',
            { code: 'BAD0-0000', partnerConsent: false },
            '10.0.0.9',
          ),
        ).rejects.toThrow();
      }
      await expect(
        service.redeemVoucher(
          'u-brute',
          { code: 'BAD0-0000', partnerConsent: false },
          '10.0.0.9',
        ),
      ).rejects.toThrow(HttpException);
    });
  });

  describe('previewCheckout & pace limits & tier rules', () => {
    const setupActiveVoucherAndBookings = (
      voucherTier: string,
      activeBookings: any[] = [],
    ) => {
      const futureExp = new Date(Date.now() + 90 * 86400_000);
      voucherRepo.find.mockResolvedValue([
        {
          voucherId: 'v-1',
          code: 'CARE-1111',
          batchId: 'b-1',
          partnerId: 'p-1',
          sizeTier: voucherTier,
          creditsTotal: 6,
          status: VoucherStatus.ACTIVATED,
          activatedByUserId: 'u-1',
          activatedAt: new Date(),
          expiresAt: futureExp,
          createdOn: new Date(),
        },
      ]);
      ledgerRepo.find.mockResolvedValue([
        {
          entryId: 'e-1',
          voucherId: 'v-1',
          userId: 'u-1',
          event: CreditLedgerEvent.GRANTED,
          amount: 6,
          createdOn: new Date(),
        },
      ]);
      dataSource.manager.createQueryBuilder.mockReturnValue({
        where: () => ({
          andWhere: () => ({
            andWhere: () => ({
              getMany: async () => activeBookings,
            }),
          }),
        }),
      });
    };

    it('charges add-ons only on card when booking with a matching voucher tier', async () => {
      setupActiveVoucherAndBookings('small_car');
      vehicleRepo.find.mockResolvedValue([
        {
          vehicleId: 'veh-1',
          ownerId: 'u-1',
          make: 'VW',
          model: 'Polo',
          registrationNumber: 'AB12CDE',
          vehicleType: 'small_car',
          lastCreditWashAt: null,
          createdOn: new Date(),
        },
      ]);
      addonRepo.find.mockResolvedValue([
        { addonId: 'add-1', name: 'Wax Coat', price: '12.00', isActive: true },
      ]);

      const preview = await service.previewCheckout('u-1', {
        vehicleIds: ['veh-1'],
        addonIdsByVehicle: { 'veh-1': ['add-1'] },
        bookingTime: new Date(Date.now() + 72 * 3600_000).toISOString(),
      });

      expect(preview.hasValidCredits).toBe(true);
      expect(preview.recommendedPaymentMethod).toBe(BookingPaymentMethod.SPLIT);
      expect(preview.totalCardIfCredit).toBe(12);
      expect(preview.vehicles[0].tierDifferenceAmount).toBe(0);
    });

    it('charges tier price difference on a larger standard vehicle than voucher tier', async () => {
      setupActiveVoucherAndBookings('small_car');
      vehicleRepo.find.mockResolvedValue([
        {
          vehicleId: 'veh-suv',
          ownerId: 'u-1',
          make: 'BMW',
          model: 'X5',
          registrationNumber: 'SUV123',
          vehicleType: 'large_suv_van',
          lastCreditWashAt: null,
          createdOn: new Date(),
        },
      ]);

      const preview = await service.previewCheckout('u-1', {
        vehicleIds: ['veh-suv'],
        bookingTime: new Date(Date.now() + 72 * 3600_000).toISOString(),
      });

      expect(preview.hasValidCredits).toBe(true);
      expect(preview.vehicles[0].tierDifferenceAmount).toBe(20); // £60 - £40
      expect(preview.totalCardIfCredit).toBe(20);
    });

    it('requires custom invoice (NIL credits) for vehicles larger than standard tiers', async () => {
      setupActiveVoucherAndBookings('large_suv_van');
      vehicleRepo.find.mockResolvedValue([
        {
          vehicleId: 'veh-fleet',
          ownerId: 'u-1',
          make: 'Mercedes',
          model: 'Sprinter Fleet',
          registrationNumber: 'FLT999',
          vehicleType: 'corporate_fleet',
          lastCreditWashAt: null,
          createdOn: new Date(),
        },
      ]);

      const preview = await service.previewCheckout('u-1', {
        vehicleIds: ['veh-fleet'],
        bookingTime: new Date(Date.now() + 72 * 3600_000).toISOString(),
      });

      expect(preview.requiresCustomInvoice).toBe(true);
      expect(preview.hasValidCredits).toBe(false);
      expect(preview.creditsRequired).toBe(0);
    });

    it('allows 2 different vehicles on the same day using 2 credits from one pool', async () => {
      setupActiveVoucherAndBookings('family_car');
      vehicleRepo.find.mockResolvedValue([
        {
          vehicleId: 'veh-1',
          ownerId: 'u-1',
          make: 'VW',
          model: 'Golf',
          registrationNumber: 'CAR1',
          vehicleType: 'small_car',
          lastCreditWashAt: null,
          createdOn: new Date(),
        },
        {
          vehicleId: 'veh-2',
          ownerId: 'u-1',
          make: 'Audi',
          model: 'A4',
          registrationNumber: 'CAR2',
          vehicleType: 'family_car',
          lastCreditWashAt: null,
          createdOn: new Date(),
        },
      ]);

      const preview = await service.previewCheckout('u-1', {
        vehicleIds: ['veh-1', 'veh-2'],
        bookingTime: new Date(Date.now() + 72 * 3600_000).toISOString(),
      });

      expect(preview.hasValidCredits).toBe(true);
      expect(preview.creditsRequired).toBe(2);
      expect(preview.totalCardIfCredit).toBe(0);
    });

    it('blocks the same vehicle from using two credit washes inside 28-day pace limit', async () => {
      const washDate = new Date(Date.now() + 5 * 86400_000);
      setupActiveVoucherAndBookings('small_car', [
        {
          bookingId: 'b-existing',
          vehicleId: 'veh-1',
          bookingTime: washDate,
          status: BookingStatus.BOOKED,
          creditsUsed: 1,
          paymentMethod: BookingPaymentMethod.CREDIT,
        },
      ]);
      vehicleRepo.find.mockResolvedValue([
        {
          vehicleId: 'veh-1',
          ownerId: 'u-1',
          make: 'VW',
          model: 'Polo',
          registrationNumber: 'CAR1',
          vehicleType: 'small_car',
          lastCreditWashAt: null,
          createdOn: new Date(),
        },
      ]);

      const preview = await service.previewCheckout('u-1', {
        vehicleIds: ['veh-1'],
        bookingTime: new Date(
          washDate.getTime() + 10 * 86400_000,
        ).toISOString(),
      });

      expect(preview.hasValidCredits).toBe(false);
      expect(preview.vehicles[0].creditApplicable).toBe(false);
      expect(preview.vehicles[0].creditReasonBlocked).toContain('28 days');
    });

    it('hides credit option once vouchers are expired', async () => {
      voucherRepo.find.mockResolvedValue([
        {
          voucherId: 'v-exp',
          code: 'OLD1-2222',
          batchId: 'b-1',
          partnerId: 'p-1',
          sizeTier: 'small_car',
          creditsTotal: 6,
          status: VoucherStatus.ACTIVATED,
          activatedByUserId: 'u-1',
          activatedAt: new Date('2025-01-01'),
          expiresAt: new Date('2025-10-01'),
          createdOn: new Date('2025-01-01'),
        },
      ]);
      ledgerRepo.find.mockResolvedValue([
        {
          entryId: 'e-1',
          voucherId: 'v-exp',
          userId: 'u-1',
          event: CreditLedgerEvent.GRANTED,
          amount: 6,
          createdOn: new Date('2025-01-01'),
        },
      ]);

      const summary = await service.getCustomerCreditSummary('u-1');
      expect(summary.totalAvailableCredits).toBe(0);
    });
  });

  describe('partner usage report consent gating', () => {
    it('includes customer names only where partnerConsent is true', async () => {
      partnerRepo.findOne.mockResolvedValue({
        partnerId: 'p-1',
        name: 'Aberdeen Motors',
        partnerType: PartnerType.DEALER,
        isActive: true,
        createdOn: new Date(),
      });
      const soon = new Date(Date.now() + 10 * 86400_000);
      voucherRepo.find.mockResolvedValue([
        {
          voucherId: 'v-consent',
          code: 'CONS-1111',
          partnerId: 'p-1',
          sizeTier: 'small_car',
          creditsTotal: 6,
          status: VoucherStatus.ACTIVATED,
          activatedByUserId: 'u-yes',
          activatedAt: new Date(),
          expiresAt: soon,
          createdOn: new Date(),
          activatedBy: {
            userId: 'u-yes',
            firstName: 'Alice',
            lastName: 'Consented',
            displayName: 'Alice Consented',
            partnerConsent: true,
            partnerConsentAt: new Date(),
          },
        },
        {
          voucherId: 'v-noconsent',
          code: 'PRIV-2222',
          partnerId: 'p-1',
          sizeTier: 'small_car',
          creditsTotal: 6,
          status: VoucherStatus.ACTIVATED,
          activatedByUserId: 'u-no',
          activatedAt: new Date(),
          expiresAt: soon,
          createdOn: new Date(),
          activatedBy: {
            userId: 'u-no',
            firstName: 'Bob',
            lastName: 'Private',
            displayName: 'Bob Private',
            partnerConsent: false,
            partnerConsentAt: null,
          },
        },
      ]);
      ledgerRepo.find.mockResolvedValue([
        {
          entryId: 'e1',
          voucherId: 'v-consent',
          userId: 'u-yes',
          event: CreditLedgerEvent.GRANTED,
          amount: 6,
          createdOn: new Date(),
        },
        {
          entryId: 'e2',
          voucherId: 'v-noconsent',
          userId: 'u-no',
          event: CreditLedgerEvent.GRANTED,
          amount: 6,
          createdOn: new Date(),
        },
      ]);

      const report = await service.getPartnerUsageReport('p-1');
      expect(report.consentedCustomers).toHaveLength(1);
      expect(report.consentedCustomers[0].customerName).toBe('Alice Consented');
      expect(report.expiringVouchers).toHaveLength(2);
      const privRow = report.expiringVouchers.find(
        (r) => r.code === 'PRIV-2222',
      );
      expect(privRow?.customerName).toBeNull();
      expect(privRow?.hasPartnerConsent).toBe(false);
    });
  });

  describe('admin required reason validation', () => {
    it('requires a reason for credit adjustment', async () => {
      await expect(
        service.adjustCredits('v-1', { amount: 1, reason: '   ' }, 'admin-1'),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('QR code CSV and PDF batch exports', () => {
    it('generates CSV and PDF containing https://nexaautocare.com/redeem?code=... and never .co.uk', async () => {
      batchRepo.findOne.mockResolvedValue({
        batchId: 'batch-1',
        batchCode: 'NEXA-LPG-01',
        sizeTier: 'small_car',
        partner: { name: 'Lexus Parks Group' },
      });
      voucherRepo.find.mockResolvedValue([
        {
          voucherId: 'v-1',
          code: 'DYY4-8ZCD',
          sizeTier: 'small_car',
          creditsTotal: 6,
          status: VoucherStatus.ISSUED,
        },
      ]);

      const csvResult = await service.generateBatchCsv(
        'batch-1',
        'https://nexaautocare.com/',
      );
      expect(csvResult.csv).toContain(
        'https://nexaautocare.com/redeem?code=DYY4-8ZCD',
      );
      expect(csvResult.csv).not.toContain('nexaautocare.co.uk');

      const pdfResult = await service.generateBatchPdfBuffer(
        'batch-1',
        'https://nexaautocare.com/',
      );
      expect(pdfResult.filename).toBe('NEXA-LPG-01-qr-vouchers.pdf');
      expect(pdfResult.buffer.subarray(0, 4).toString('utf8')).toBe('%PDF');
      // Verify the uncompressed PDF text/streams do not reference the wrong .co.uk domain
      expect(pdfResult.buffer.toString('latin1')).not.toContain(
        'nexaautocare.co.uk',
      );
    });
  });
});
