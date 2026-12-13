import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { BookingStatus, ServiceType } from '@nexa/shared';
import {
  Booking,
  Vehicle,
  ServiceAddon,
  Review,
} from '../../database/entities';
import { BookingsService } from './bookings.service';
import {
  BookingCancelledEvent,
  BookingCreatedEvent,
  BookingPaymentLinkEvent,
  BookingStatusChangedEvent,
} from './events/booking.events';
import { SettingsService } from '../settings/settings.service';
import { PromotionsService } from '../promotions/promotions.service';

describe('BookingsService', () => {
  let service: BookingsService;
  let bookingRepo: any;
  let vehicleRepo: any;
  let addonRepo: any;
  let reviewRepo: any;
  let events: any;
  let settingsService: any;
  let promotionsService: any;

  beforeEach(async () => {
    bookingRepo = {
      create: jest.fn(),
      save: jest.fn(),
      find: jest.fn(),
      findOne: jest.fn(),
    };
    vehicleRepo = {
      find: jest.fn(),
      findOne: jest.fn(),
    };
    addonRepo = {
      find: jest.fn(),
    };
    reviewRepo = {
      findOne: jest.fn(),
    };
    events = {
      emit: jest.fn(),
    };
    settingsService = {
      findOne: jest.fn().mockResolvedValue(null),
    };
    promotionsService = {
      findBestActivePromotion: jest.fn().mockResolvedValue(null),
      calculateDiscount: jest
        .fn()
        .mockResolvedValue({ discount: 0, isFree: false }),
      recordRedemption: jest.fn(),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BookingsService,
        { provide: getRepositoryToken(Booking), useValue: bookingRepo },
        { provide: getRepositoryToken(Vehicle), useValue: vehicleRepo },
        { provide: getRepositoryToken(ServiceAddon), useValue: addonRepo },
        { provide: getRepositoryToken(Review), useValue: reviewRepo },
        { provide: EventEmitter2, useValue: events },
        { provide: SettingsService, useValue: settingsService },
        { provide: PromotionsService, useValue: promotionsService },
      ],
    }).compile();

    service = module.get<BookingsService>(BookingsService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('create', () => {
    it('should create a booking and return it', async () => {
      vehicleRepo.findOne.mockResolvedValue({ vehicleId: 'v1' });
      bookingRepo.create.mockReturnValue({ bookingId: 'b1' });
      bookingRepo.save.mockResolvedValue({ bookingId: 'b1' });
      bookingRepo.findOne.mockResolvedValue({
        bookingId: 'b1',
        customer: {},
      });

      const futureDate = new Date(
        Date.now() + 48 * 60 * 60 * 1000,
      ).toISOString();
      const dto = {
        vehicleId: 'v1',
        serviceType: ServiceType.BASIC,
        bookingTime: futureDate,
        serviceAddress: '123 Test St',
        servicePhone: '+447700900000',
        agreedSafeSpace: true,
        agreedDetailsCorrect: true,
      };

      const result = await service.create('u1', dto);

      expect(vehicleRepo.findOne).toHaveBeenCalledWith({
        where: { vehicleId: 'v1', ownerId: 'u1' },
      });
      expect(bookingRepo.save).toHaveBeenCalled();
      expect(result.bookingId).toBe('b1');
    });

    it('should throw BadRequestException if vehicle not found or not owned', async () => {
      vehicleRepo.findOne.mockResolvedValue(null);

      const futureDate = new Date(
        Date.now() + 48 * 60 * 60 * 1000,
      ).toISOString();
      const dto = {
        vehicleId: 'v1',
        serviceType: ServiceType.BASIC,
        bookingTime: futureDate,
        serviceAddress: '123 Test St',
        servicePhone: '+447700900000',
        agreedSafeSpace: true,
        agreedDetailsCorrect: true,
      };

      await expect(service.create('u1', dto)).rejects.toThrow(
        BadRequestException,
      );
      expect(bookingRepo.save).not.toHaveBeenCalled();
    });

    it('should reject a booking on an admin-blocked day', async () => {
      vehicleRepo.findOne.mockResolvedValue({ vehicleId: 'v1' });
      const bookingTime = new Date(Date.now() + 72 * 60 * 60 * 1000);
      const dateKey = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Europe/London',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(bookingTime);
      settingsService.findOne.mockImplementation(async (key: string) =>
        key === 'blocked_booking_dates'
          ? { key, value: JSON.stringify([{ date: dateKey }]) }
          : null,
      );

      await expect(
        service.create('u1', {
          vehicleId: 'v1',
          serviceType: ServiceType.BASIC,
          bookingTime: bookingTime.toISOString(),
          serviceAddress: '123 Test St',
          servicePhone: '+447700900000',
          agreedSafeSpace: true,
          agreedDetailsCorrect: true,
        }),
      ).rejects.toThrow(/not available on the selected date/);
      expect(bookingRepo.save).not.toHaveBeenCalled();
    });

    it('should create a multi-vehicle batch charging the booking fee once', async () => {
      settingsService.findOne.mockImplementation(async (key: string) =>
        key === 'booking_fee' ? { key, value: '1.49' } : null,
      );
      vehicleRepo.find.mockResolvedValue([
        { vehicleId: 'v1', ownerId: 'u1', vehicleType: 'small_car' },
        { vehicleId: 'v2', ownerId: 'u1', vehicleType: 'family_car' },
      ]);
      bookingRepo.create.mockImplementation((input: any) => input);
      let idx = 0;
      bookingRepo.save.mockImplementation(async (b: any) => ({
        ...b,
        bookingId: `b${++idx}`,
      }));
      bookingRepo.findOne.mockImplementation(async ({ where }: any) => ({
        bookingId: where.bookingId,
        price: where.bookingId === 'b1' ? '41.49' : '50.00',
      }));

      const futureDate = new Date(
        Date.now() + 72 * 60 * 60 * 1000,
      ).toISOString();
      const result = await service.createBatch('u1', {
        vehicles: [{ vehicleId: 'v1' }, { vehicleId: 'v2' }],
        bookingTime: futureDate,
        serviceAddress: '123 Test St',
        servicePhone: '+447700900000',
        agreedSafeSpace: true,
        agreedDetailsCorrect: true,
      });

      expect(result).toHaveLength(2);
      expect(bookingRepo.create).toHaveBeenNthCalledWith(
        1,
        expect.objectContaining({ vehicleId: 'v1', price: '41.49' }),
      );
      expect(bookingRepo.create).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({ vehicleId: 'v2', price: '50.00' }),
      );
    });
  });

  describe('verifyMyBooking', () => {
    it('should return booking if found and owned by user', async () => {
      bookingRepo.findOne.mockResolvedValue({ bookingId: 'b1', userId: 'u1' });
      const result = await service.verifyMyBooking('b1', 'u1');
      expect(result.bookingId).toBe('b1');
    });

    it('should throw NotFoundException if booking does not exist', async () => {
      bookingRepo.findOne.mockResolvedValue(null);
      await expect(service.verifyMyBooking('b1', 'u1')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('should throw ForbiddenException if user does not own booking', async () => {
      bookingRepo.findOne.mockResolvedValue({ bookingId: 'b1', userId: 'u2' });
      await expect(service.verifyMyBooking('b1', 'u1')).rejects.toThrow(
        ForbiddenException,
      );
    });
  });

  describe('updateStatus', () => {
    it('should update status and emit status_changed event', async () => {
      const booking = {
        bookingId: 'b1',
        userId: 'u1',
        status: BookingStatus.BOOKED,
      };
      // mock for verifyMyBooking
      bookingRepo.findOne.mockResolvedValueOnce(booking);
      // mock for findByIdWithRelations
      bookingRepo.findOne.mockResolvedValueOnce({
        ...booking,
        status: BookingStatus.ACCEPTED,
      });

      const result = await service.updateStatus(
        'b1',
        'u1',
        BookingStatus.ACCEPTED,
      );

      expect(bookingRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ status: BookingStatus.ACCEPTED }),
      );
      expect(events.emit).toHaveBeenCalledWith(
        BookingStatusChangedEvent.EVENT_NAME,
        expect.any(BookingStatusChangedEvent),
      );
      expect(result.status).toBe(BookingStatus.ACCEPTED);
    });

    it('should throw BadRequestException for invalid transition', async () => {
      const booking = {
        bookingId: 'b1',
        userId: 'u1',
        status: BookingStatus.COMPLETED,
      };
      bookingRepo.findOne.mockResolvedValue(booking);

      await expect(
        service.updateStatus('b1', 'u1', BookingStatus.BOOKED),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('cancel', () => {
    it('should cancel booking and emit cancelled event', async () => {
      const booking = {
        bookingId: 'b1',
        userId: 'u1',
        status: BookingStatus.BOOKED,
      };
      bookingRepo.findOne.mockResolvedValue(booking);

      await service.cancel('b1', 'u1');

      expect(bookingRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ status: BookingStatus.CANCELLED }),
      );
      expect(events.emit).toHaveBeenCalledWith(
        BookingCancelledEvent.EVENT_NAME,
        expect.any(BookingCancelledEvent),
      );
    });
  });

  describe('admin actions', () => {
    it('should accept booking', async () => {
      const booking = {
        bookingId: 'b1',
        userId: 'u1',
        status: BookingStatus.BOOKED,
      };
      bookingRepo.findOne.mockResolvedValue(booking);
      await service.acceptBooking('b1', 'u1');
      expect(bookingRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ status: BookingStatus.ACCEPTED }),
      );
    });

    it('should mark booking as in-progress', async () => {
      const booking = {
        bookingId: 'b1',
        userId: 'u1',
        status: BookingStatus.ACCEPTED,
      };
      bookingRepo.findOne.mockResolvedValue(booking);
      await service.inProgressBooking('b1', 'u1');
      expect(bookingRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ status: BookingStatus.IN_PROGRESS }),
      );
    });

    it('should mark booking as completed', async () => {
      const booking = {
        bookingId: 'b1',
        userId: 'u1',
        status: BookingStatus.IN_PROGRESS,
      };
      bookingRepo.findOne.mockResolvedValue(booking);
      await service.completeBooking('b1', 'u1');
      expect(bookingRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ status: BookingStatus.COMPLETED }),
      );
    });
  });

  describe('queries', () => {
    it('findAllByUser should return list of bookings', async () => {
      const bookings = [{ bookingId: 'b1' }, { bookingId: 'b2' }];
      bookingRepo.find.mockResolvedValue(bookings);
      const result = await service.findAllByUser('u1');
      expect(result).toEqual(bookings);
      expect(bookingRepo.find).toHaveBeenCalledWith({
        where: { userId: 'u1' },
        relations: ['vehicle'],
        order: { bookingTime: 'DESC' },
      });
    });

    it('findById should return booking', async () => {
      bookingRepo.findOne.mockResolvedValue({ bookingId: 'b1' });
      const result = await service.findById('b1');
      expect(result.bookingId).toBe('b1');
    });

    it('findById should throw NotFoundException', async () => {
      bookingRepo.findOne.mockResolvedValue(null);
      await expect(service.findById('b1')).rejects.toThrow(NotFoundException);
    });

    it('findByIdWithRelations should return booking', async () => {
      bookingRepo.findOne.mockResolvedValue({ bookingId: 'b1' });
      const result = await service.findByIdWithRelations('b1');
      expect(result.bookingId).toBe('b1');
    });

    it('findByIdWithRelations should throw NotFoundException', async () => {
      bookingRepo.findOne.mockResolvedValue(null);
      await expect(service.findByIdWithRelations('b1')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('toResponse', () => {
    it('should map booking to response with vehicle relation', () => {
      const date = new Date();
      const booking = {
        bookingId: 'b1',
        vehicleId: 'v1',
        serviceType: ServiceType.BASIC,
        bookingTime: date,
        serviceAddress: '123 St',
        price: '29.99',
        status: BookingStatus.BOOKED,
        createdOn: date,
        vehicle: {
          make: 'Ford',
          model: 'Focus',
          registrationNumber: 'AB12 CDE',
        },
      } as any;

      const res = service.toResponse(booking);
      expect(res.vehicleSummary).toBe('Ford Focus (AB12 CDE)');
      expect(res.bookingId).toBe('b1');
    });

    it('should map booking to response without vehicle relation', () => {
      const date = new Date();
      const booking = {
        bookingId: 'b1',
        vehicleId: 'v1',
        serviceType: ServiceType.BASIC,
        bookingTime: date,
        serviceAddress: '123 St',
        price: '29.99',
        status: BookingStatus.BOOKED,
        createdOn: date,
      } as any;

      const res = service.toResponse(booking);
      expect(res.vehicleSummary).toBe('v1');
    });
  });

  describe('getBasePriceForCategory', () => {
    it('should resolve base price for SEDAN to family_car price (50.00)', async () => {
      settingsService.findOne.mockResolvedValue({
        key: 'vehicle_categories',
        value: JSON.stringify({
          small_car: { display_name: 'Small Car', price: 40.0 },
          family_car: { display_name: 'Family Car', price: 50.0 },
          large_suv_van: { display_name: 'Large SUV', price: 60.0 },
        }),
      });

      const price = await service.getBasePriceForCategory('SEDAN');
      expect(price).toBe(50.0);
    });

    it('should resolve base price for small_car (40.00)', async () => {
      settingsService.findOne.mockResolvedValue({
        key: 'vehicle_categories',
        value: JSON.stringify({
          small_car: { display_name: 'Small Car', price: 40.0 },
          family_car: { display_name: 'Family Car', price: 50.0 },
        }),
      });

      const price = await service.getBasePriceForCategory('small_car');
      expect(price).toBe(40.0);
    });

    it('should fallback to default rate when setting is missing', async () => {
      settingsService.findOne.mockResolvedValue(null);

      const price = await service.getBasePriceForCategory('sedan');
      expect(price).toBe(50.0);
    });
  });

  describe('DTO Phone Validation (BUG-34)', () => {
    const { plainToInstance } = require('class-transformer');
    const { validate } = require('class-validator');
    const {
      CreateBookingDto,
      CreateBatchBookingDto,
    } = require('./dto/create-booking.dto');
    const {
      CreateCorporateFleetEnquiryDto,
    } = require('../corporate/dto/corporate.dto');

    it('rejects non-phone characters in CreateBookingDto.servicePhone', async () => {
      const dto = plainToInstance(CreateBookingDto, {
        vehicleId: '018f3b2c-1234-7000-8000-000000000001',
        bookingTime: new Date(Date.now() + 86400000).toISOString(),
        serviceAddress: '10 Union Street, Aberdeen',
        servicePhone: 'not-a-phone-number!',
        agreedSafeSpace: true,
        agreedDetailsCorrect: true,
      });
      const errors = await validate(dto);
      expect(errors.some((e: any) => e.property === 'servicePhone')).toBe(true);
    });

    it('accepts valid UK/international phone numbers in CreateBookingDto.servicePhone', async () => {
      const dto = plainToInstance(CreateBookingDto, {
        vehicleId: '018f3b2c-1234-7000-8000-000000000001',
        bookingTime: new Date(Date.now() + 86400000).toISOString(),
        serviceAddress: '10 Union Street, Aberdeen',
        servicePhone: '+44 7700 900123',
        agreedSafeSpace: true,
        agreedDetailsCorrect: true,
      });
      const errors = await validate(dto);
      expect(errors.some((e: any) => e.property === 'servicePhone')).toBe(
        false,
      );
    });

    it('rejects non-phone characters in CreateBatchBookingDto.servicePhone', async () => {
      const dto = plainToInstance(CreateBatchBookingDto, {
        vehicles: [{ vehicleId: '018f3b2c-1234-7000-8000-000000000001' }],
        bookingTime: new Date(Date.now() + 86400000).toISOString(),
        serviceAddress: '10 Union Street, Aberdeen',
        servicePhone: 'abc123xyz',
        agreedSafeSpace: true,
        agreedDetailsCorrect: true,
      });
      const errors = await validate(dto);
      expect(errors.some((e: any) => e.property === 'servicePhone')).toBe(true);
    });

    it('rejects non-phone characters in CreateCorporateFleetEnquiryDto.businessPhone', async () => {
      const dto = plainToInstance(CreateCorporateFleetEnquiryDto, {
        companyName: 'Acme Corp Ltd',
        contactPerson: 'Jane Doe',
        businessEmail: 'jane@acme.co.uk',
        businessPhone: 'call-me-maybe',
        fleetSize: 10,
      });
      const errors = await validate(dto);
      expect(errors.some((e: any) => e.property === 'businessPhone')).toBe(
        true,
      );
    });

    it('accepts valid phone numbers in CreateCorporateFleetEnquiryDto.businessPhone', async () => {
      const dto = plainToInstance(CreateCorporateFleetEnquiryDto, {
        companyName: 'Acme Corp Ltd',
        contactPerson: 'Jane Doe',
        businessEmail: 'jane@acme.co.uk',
        businessPhone: '01224 555666',
        fleetSize: 10,
      });
      const errors = await validate(dto);
      expect(errors.some((e: any) => e.property === 'businessPhone')).toBe(
        false,
      );
    });
  });

  describe('Granular Blocked Time Slots', () => {
    it('should reject a booking on an individually blocked time slot while allowing open slots on the same day', async () => {
      vehicleRepo.findOne.mockResolvedValue({
        vehicleId: 'v1',
        ownerId: 'u1',
        vehicleType: 'small_car',
      });
      const baseDate = new Date(Date.now() + 72 * 60 * 60 * 1000);
      const dateKey = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Europe/London',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }).format(baseDate);
      const blockedTime = new Date(`${dateKey}T13:00:00.000Z`);
      const openTime = new Date(`${dateKey}T09:00:00.000Z`);

      const blockedHour = Number(
        new Intl.DateTimeFormat('en-GB', {
          timeZone: 'Europe/London',
          hour: '2-digit',
          hour12: false,
        }).format(blockedTime),
      ) % 24;

      settingsService.findOne.mockImplementation(async (key: string) =>
        key === 'blocked_booking_slots'
          ? {
              key,
              value: JSON.stringify([
                {
                  date: dateKey,
                  slotKey: 'afternoon',
                  hour: blockedHour,
                  reason: 'Van maintenance',
                },
              ]),
            }
          : null,
      );

      await expect(
        service.create('u1', {
          vehicleId: 'v1',
          serviceType: ServiceType.BASIC,
          bookingTime: blockedTime.toISOString(),
          serviceAddress: '123 Test St',
          servicePhone: '+447700900000',
          agreedSafeSpace: true,
          agreedDetailsCorrect: true,
        }),
      ).rejects.toThrow(/time slot is unavailable/i);

      bookingRepo.create.mockImplementation((input: any) => ({
        ...input,
        bookingId: 'b-open',
        createdOn: new Date(),
      }));
      bookingRepo.save.mockImplementation(async (b: any) => b);
      bookingRepo.findOne.mockResolvedValue({
        bookingId: 'b-open',
        vehicleId: 'v1',
        serviceType: ServiceType.BASIC,
        bookingTime: openTime,
        serviceAddress: '123 Test St',
        price: '40.00',
        status: BookingStatus.BOOKED,
        createdOn: new Date(),
      });

      const allowed = await service.create('u1', {
        vehicleId: 'v1',
        serviceType: ServiceType.BASIC,
        bookingTime: openTime.toISOString(),
        serviceAddress: '123 Test St',
        servicePhone: '+447700900000',
        agreedSafeSpace: true,
        agreedDetailsCorrect: true,
      });
      expect(allowed.bookingId).toBe('b-open');
    });
  });

  describe('Vendor Completion Confirmation Gate', () => {
    it('should block adminUpdateStatus to COMPLETED when vendor has not confirmed', async () => {
      bookingRepo.findOne.mockResolvedValue({
        bookingId: 'b1',
        vendorId: 'vend-1',
        status: BookingStatus.IN_PROGRESS,
        vendorConfirmedAt: null,
      });

      await expect(
        service.adminUpdateStatus('b1', BookingStatus.COMPLETED),
      ).rejects.toThrow(/vendor confirms completion/i);
    });

    it('should allow adminUpdateStatus to COMPLETED when vendorConfirmedAt is present', async () => {
      const confirmedBooking = {
        bookingId: 'b1',
        vendorId: 'vend-1',
        status: BookingStatus.IN_PROGRESS,
        vendorConfirmedAt: new Date(),
        bookingTime: new Date(),
        createdOn: new Date(),
      };
      bookingRepo.findOne.mockResolvedValue(confirmedBooking);
      bookingRepo.save.mockResolvedValue({
        ...confirmedBooking,
        status: BookingStatus.COMPLETED,
      });

      const updated = await service.adminUpdateStatus(
        'b1',
        BookingStatus.COMPLETED,
      );
      expect(updated.status).toBe(BookingStatus.COMPLETED);
    });

    it('should allow assigned vendor to confirm completion and set vendorConfirmedAt', async () => {
      const assigned = {
        bookingId: 'b1',
        userId: 'cust-1',
        vendorId: 'vend-1',
        status: BookingStatus.IN_PROGRESS,
        creditsUsed: 0,
        bookingTime: new Date(),
        createdOn: new Date(),
      };
      bookingRepo.findOne.mockResolvedValue(assigned);
      bookingRepo.save.mockImplementation(async (b: any) => b);

      const result = await service.vendorConfirmCompletion(
        'b1',
        'vend-1',
        'All cleaned',
      );
      expect(result.status).toBe(BookingStatus.COMPLETED);
      expect(result.vendorConfirmedAt).toBeInstanceOf(Date);
      expect(result.vendorConfirmedBy).toBe('vend-1');
      expect(result.vendorCompletionNotes).toBe('All cleaned');
      expect(events.emit).toHaveBeenCalledWith(
        BookingStatusChangedEvent.EVENT_NAME,
        expect.any(BookingStatusChangedEvent),
      );
    });

    it('should forbid a different vendor from confirming completion', async () => {
      bookingRepo.findOne.mockResolvedValue({
        bookingId: 'b1',
        vendorId: 'vend-1',
        status: BookingStatus.IN_PROGRESS,
      });

      await expect(
        service.vendorConfirmCompletion('b1', 'vend-other'),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('Customer and Admin Rebooking', () => {
    it('should create an admin rebook with structured address and emit BookingPaymentLinkEvent', async () => {
      const prevTime = new Date(Date.now() - 7 * 24 * 60 * 60 * 1000);
      const sourceBooking = {
        bookingId: 'b-prev',
        userId: 'cust-1',
        vehicleId: 'v1',
        serviceType: ServiceType.BASIC,
        bookingTime: prevTime,
        serviceAddress: '10 Union Street, Aberdeen',
        servicePhone: '+447700900111',
        latitude: '57.1497',
        longitude: '-2.0943',
        addressLine1: '10 Union Street',
        postTown: 'ABERDEEN',
        postcode: 'AB10 1AB',
        uprn: '12345',
        addons: [{ addonId: 'a1', name: 'Tyre Shine', price: '5.00' }],
        agreedSafeSpace: true,
        agreedDetailsCorrect: true,
      };
      const newBookingTime = new Date(Date.now() + 72 * 60 * 60 * 1000);

      bookingRepo.findOne.mockImplementation(async ({ where }: any) => {
        if (where.bookingId === 'b-prev') return sourceBooking;
        return {
          ...sourceBooking,
          bookingId: 'b-new',
          bookingReference: 'BKG-NEW1',
          bookingTime: newBookingTime,
          price: '45.00',
          status: BookingStatus.BOOKED,
          createdOn: new Date(),
        };
      });
      vehicleRepo.findOne.mockResolvedValue({
        vehicleId: 'v1',
        ownerId: 'cust-1',
        vehicleType: 'small_car',
      });
      addonRepo.find.mockResolvedValue([
        { addonId: 'a1', name: 'Tyre Shine', price: '5.00', isActive: true },
      ]);
      bookingRepo.create.mockImplementation((input: any) => input);
      bookingRepo.save.mockImplementation(async (b: any) => ({
        ...b,
        bookingId: 'b-new',
      }));

      const created = await service.adminRebookFromBooking('b-prev', {
        bookingTime: newBookingTime.toISOString(),
        sendPaymentLink: true,
      });

      expect(created.bookingId).toBe('b-new');
      expect(bookingRepo.create).toHaveBeenCalledWith(
        expect.objectContaining({
          postcode: 'AB10 1AB',
          postTown: 'ABERDEEN',
          addressLine1: '10 Union Street',
        }),
      );
      expect(events.emit).toHaveBeenCalledWith(
        BookingPaymentLinkEvent.EVENT_NAME,
        expect.any(BookingPaymentLinkEvent),
      );
    });

    it('should reject customer rebook within 48 hours', async () => {
      bookingRepo.findOne.mockResolvedValue({
        bookingId: 'b-prev',
        userId: 'cust-1',
        vehicleId: 'v1',
        serviceType: ServiceType.BASIC,
        serviceAddress: '10 Union Street',
        agreedSafeSpace: true,
        agreedDetailsCorrect: true,
      });
      const tooSoon = new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString();

      await expect(
        service.rebook('b-prev', 'cust-1', { bookingTime: tooSoon }),
      ).rejects.toThrow(/48 hours in advance/i);
    });
  });
});
