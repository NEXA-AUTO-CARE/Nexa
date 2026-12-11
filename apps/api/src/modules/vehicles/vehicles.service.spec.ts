import { BadRequestException, ConflictException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Vehicle } from '../../database/entities';
import { SettingsService } from '../settings/settings.service';
import { VehiclesService } from './vehicles.service';

describe('VehiclesService', () => {
  let service: VehiclesService;
  let vehicleRepo: any;
  let settingsService: any;

  beforeEach(async () => {
    vehicleRepo = {
      count: jest.fn().mockResolvedValue(0),
      findOne: jest.fn().mockResolvedValue(null),
      create: jest.fn((data) => data),
      save: jest.fn(async (data) => ({
        vehicleId: 'v-new',
        createdOn: new Date(),
        ...data,
      })),
    };
    settingsService = {
      findOne: jest.fn().mockResolvedValue(null),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        VehiclesService,
        { provide: getRepositoryToken(Vehicle), useValue: vehicleRepo },
        { provide: SettingsService, useValue: settingsService },
      ],
    }).compile();

    service = module.get<VehiclesService>(VehiclesService);
  });

  it('allows registering up to 3 vehicles per account', async () => {
    vehicleRepo.count.mockResolvedValue(2);
    const created = await service.create('user-1', {
      registrationNumber: 'AB12 CDE',
      make: 'Toyota',
      model: 'Yaris',
      vehicleType: 'small_car',
    });
    expect(created.registrationNumber).toBe('AB12CDE');
  });

  it('rejects adding a 4th vehicle on an account', async () => {
    vehicleRepo.count.mockResolvedValue(3);
    await expect(
      service.create('user-1', {
        registrationNumber: 'XY99 ZZZ',
        make: 'Ford',
        model: 'Focus',
        vehicleType: 'family_car',
      }),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects duplicate registration on the same account', async () => {
    vehicleRepo.count.mockResolvedValue(1);
    vehicleRepo.findOne.mockResolvedValue({ vehicleId: 'existing' });
    await expect(
      service.create('user-1', {
        registrationNumber: 'AB12 CDE',
        make: 'Toyota',
        model: 'Yaris',
        vehicleType: 'small_car',
      }),
    ).rejects.toThrow(ConflictException);
  });
});
