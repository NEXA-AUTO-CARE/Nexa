import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import {
  VOUCHER_MAX_VEHICLES_PER_ACCOUNT,
  VOUCHER_SETTINGS_KEY,
  type VehicleResponse,
  type VoucherSettingsConfig,
} from '@nexa/shared';
import { Repository } from 'typeorm';
import { Vehicle } from '../../database/entities';
import { SettingsService } from '../settings/settings.service';
import { CreateVehicleDto } from './dto/create-vehicle.dto';
import { UpdateVehicleDto } from './dto/update-vehicle.dto';

@Injectable()
export class VehiclesService {
  constructor(
    @InjectRepository(Vehicle)
    private readonly vehicleRepo: Repository<Vehicle>,
    @Optional()
    private readonly settingsService?: SettingsService,
  ) {}

  private async getMaxVehiclesPerAccount(): Promise<number> {
    try {
      const s = await this.settingsService?.findOne(VOUCHER_SETTINGS_KEY);
      if (s?.value) {
        const parsed = JSON.parse(s.value) as Partial<VoucherSettingsConfig>;
        if (
          typeof parsed.maxVehiclesPerAccount === 'number' &&
          parsed.maxVehiclesPerAccount > 0
        ) {
          return parsed.maxVehiclesPerAccount;
        }
      }
    } catch {
      // fallback
    }
    return VOUCHER_MAX_VEHICLES_PER_ACCOUNT;
  }

  async create(ownerId: string, dto: CreateVehicleDto): Promise<Vehicle> {
    const maxVehicles = await this.getMaxVehiclesPerAccount();
    const currentCount = await this.vehicleRepo.count({ where: { ownerId } });
    if (currentCount >= maxVehicles) {
      throw new BadRequestException(
        `You can register up to ${maxVehicles} vehicles on one account. For more vehicles, please submit a fleet enquiry for a standard-rate care plan.`,
      );
    }
    const normalizedReg = dto.registrationNumber
      .toUpperCase()
      .replace(/\s/g, '');

    const existing = await this.vehicleRepo.findOne({
      where: { ownerId, registrationNumber: normalizedReg },
    });
    if (existing) {
      throw new ConflictException(
        'This vehicle is already registered in your garage',
      );
    }

    const vehicle = this.vehicleRepo.create({
      ownerId,
      registrationNumber: normalizedReg,
      make: dto.make.trim(),
      model: dto.model.trim(),
      vehicleType: dto.vehicleType,
      colour: dto.colour?.trim() || null,
    });
    return this.vehicleRepo.save(vehicle);
  }

  async findAllByOwner(ownerId: string): Promise<Vehicle[]> {
    return this.vehicleRepo.find({
      where: { ownerId },
      order: { createdOn: 'DESC' },
    });
  }

  async findAllForAdmin(): Promise<Vehicle[]> {
    return this.vehicleRepo.find({
      relations: ['owner'],
      order: { createdOn: 'DESC' },
    });
  }

  async findById(vehicleId: string): Promise<Vehicle> {
    const vehicle = await this.vehicleRepo.findOne({ where: { vehicleId } });
    if (!vehicle) throw new NotFoundException('Vehicle not found');
    return vehicle;
  }

  async findByIdForOwner(vehicleId: string, ownerId: string): Promise<Vehicle> {
    const vehicle = await this.findById(vehicleId);
    if (vehicle.ownerId !== ownerId) {
      throw new ForbiddenException('You do not own this vehicle');
    }
    return vehicle;
  }

  async update(
    vehicleId: string,
    ownerId: string,
    dto: UpdateVehicleDto,
  ): Promise<Vehicle> {
    const vehicle = await this.findByIdForOwner(vehicleId, ownerId);

    if (dto.registrationNumber !== undefined) {
      const normalizedReg = dto.registrationNumber
        .toUpperCase()
        .replace(/\s/g, '');
      if (normalizedReg !== vehicle.registrationNumber) {
        const existing = await this.vehicleRepo.findOne({
          where: { ownerId, registrationNumber: normalizedReg },
        });
        if (existing) {
          throw new ConflictException(
            'This vehicle is already registered in your garage',
          );
        }
        vehicle.registrationNumber = normalizedReg;
      }
    }
    if (dto.make !== undefined) vehicle.make = dto.make.trim();
    if (dto.model !== undefined) vehicle.model = dto.model.trim();
    if (dto.vehicleType !== undefined) vehicle.vehicleType = dto.vehicleType;
    if (dto.colour !== undefined) vehicle.colour = dto.colour?.trim() || null;

    return this.vehicleRepo.save(vehicle);
  }

  async remove(vehicleId: string, ownerId: string): Promise<void> {
    const vehicle = await this.findByIdForOwner(vehicleId, ownerId);
    await this.vehicleRepo.remove(vehicle);
  }

  toResponse(vehicle: Vehicle): VehicleResponse {
    return {
      vehicleId: vehicle.vehicleId,
      registrationNumber: vehicle.registrationNumber,
      make: vehicle.make,
      model: vehicle.model,
      vehicleType: vehicle.vehicleType,
      colour: vehicle.colour,
      lastCreditWashAt: vehicle.lastCreditWashAt?.toISOString() ?? null,
      createdAt: vehicle.createdOn.toISOString(),
    };
  }
}
