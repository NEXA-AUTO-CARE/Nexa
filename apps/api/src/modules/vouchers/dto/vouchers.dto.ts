import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PartnerType } from '@nexa/shared';
import {
  IsArray,
  IsBoolean,
  IsDateString,
  IsEmail,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  Min,
  MinLength,
} from 'class-validator';

export class CreatePartnerDto {
  @ApiProperty({ example: 'Aberdeen Motors Ltd' })
  @IsString()
  @IsNotEmpty()
  name: string;

  @ApiProperty({ enum: PartnerType, example: PartnerType.DEALER })
  @IsEnum(PartnerType)
  partnerType: PartnerType;

  @ApiPropertyOptional({ example: 'Sarah Johnson' })
  @IsOptional()
  @IsString()
  contactName?: string | null;

  @ApiPropertyOptional({ example: 'partners@aberdeenmotors.co.uk' })
  @IsOptional()
  @IsEmail()
  contactEmail?: string | null;

  @ApiPropertyOptional({ example: '+447700900111' })
  @IsOptional()
  @IsString()
  contactPhone?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  notes?: string | null;
}

export class UpdatePartnerDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  name?: string;

  @ApiPropertyOptional({ enum: PartnerType })
  @IsOptional()
  @IsEnum(PartnerType)
  partnerType?: PartnerType;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  contactName?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsEmail()
  contactEmail?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  contactPhone?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isActive?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  notes?: string | null;
}

export class CreateVoucherBatchDto {
  @ApiProperty({ example: 'a1b2c3d4-...' })
  @IsUUID()
  partnerId: string;

  @ApiProperty({ example: 'small_car' })
  @IsString()
  @IsNotEmpty()
  sizeTier: string;

  @ApiProperty({ example: 25 })
  @IsInt()
  @Min(1)
  @Max(500)
  quantity: number;

  @ApiPropertyOptional({ example: 6 })
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(24)
  creditsPerVoucher?: number;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  notes?: string | null;
}

export class RedeemVoucherDto {
  @ApiProperty({ example: 'ABCD-2345' })
  @IsString()
  @IsNotEmpty()
  @MinLength(6)
  code: string;

  @ApiProperty({
    example: true,
    description: 'Customer consent for partner follow-up contact',
  })
  @IsBoolean()
  partnerConsent: boolean;
}

export class BookingCheckoutPreviewDto {
  @ApiProperty({ type: [String] })
  @IsArray()
  @IsUUID('all', { each: true })
  vehicleIds: string[];

  @ApiPropertyOptional({ type: Object })
  @IsOptional()
  @IsObject()
  addonIdsByVehicle?: Record<string, string[]>;

  @ApiProperty({ example: '2026-12-20T10:00:00.000Z' })
  @IsDateString()
  bookingTime: string;
}

export class AdminAdjustCreditsDto {
  @ApiProperty({ example: 1, description: 'Signed integer delta (+1 or -1)' })
  @IsInt()
  amount: number;

  @ApiProperty({ example: 'Goodwill credit for customer support case #412' })
  @IsString()
  @IsNotEmpty()
  reason: string;
}

export class AdminExtendExpiryDto {
  @ApiProperty({ example: '2027-09-30T23:59:59.000Z' })
  @IsDateString()
  expiresAt: string;

  @ApiProperty({ example: 'Extended by 30 days due to partner handover delay' })
  @IsString()
  @IsNotEmpty()
  reason: string;
}

export class AdminDeactivateVoucherDto {
  @ApiProperty({ example: 'Voucher reported lost by customer' })
  @IsString()
  @IsNotEmpty()
  reason: string;
}

export class AdminReplaceVoucherDto {
  @ApiProperty({ example: 'Original printed card damaged/lost' })
  @IsString()
  @IsNotEmpty()
  reason: string;
}
