import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength } from 'class-validator';
import { BookingStatus, type BookingResponse } from '@nexa/shared';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { BookingsService } from './bookings.service';

export class VendorCompleteBookingDto {
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;
}

@ApiTags('vendors')
@ApiBearerAuth('jwt')
@Controller('vendors/me/bookings')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('VENDOR')
export class VendorBookingsController {
  constructor(private readonly bookingsService: BookingsService) {}

  @Get()
  @ApiOperation({ summary: 'Vendor: list bookings assigned to me' })
  @ApiQuery({ name: 'status', required: false, enum: BookingStatus })
  @ApiOkResponse({ description: 'Assigned bookings' })
  async findMyJobs(
    @CurrentUser() user: AuthenticatedUser,
    @Query('status') status?: BookingStatus,
  ): Promise<BookingResponse[]> {
    const list = await this.bookingsService.findAllByVendor(
      user.userId,
      status,
    );
    return list.map((b) => this.bookingsService.toResponse(b));
  }

  @Get(':id')
  @ApiOperation({ summary: 'Vendor: get assigned booking details' })
  @ApiOkResponse({ description: 'Assigned booking details' })
  async findOneJob(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<BookingResponse> {
    const booking = await this.bookingsService.verifyVendorBooking(
      id,
      user.userId,
    );
    return this.bookingsService.toResponse(booking);
  }

  @Patch(':id/accept')
  @ApiOperation({ summary: 'Vendor: accept an assigned booking' })
  @ApiOkResponse({ description: 'Accepted booking' })
  async acceptJob(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<BookingResponse> {
    const booking = await this.bookingsService.vendorAcceptBooking(
      id,
      user.userId,
    );
    return this.bookingsService.toResponse(booking);
  }

  @Patch(':id/decline')
  @ApiOperation({ summary: 'Vendor: decline an assigned booking' })
  @ApiOkResponse({ description: 'Unassigned booking returned to queue' })
  async declineJob(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<BookingResponse> {
    const booking = await this.bookingsService.vendorDeclineBooking(
      id,
      user.userId,
    );
    return this.bookingsService.toResponse(booking);
  }

  @Patch(':id/start')
  @ApiOperation({ summary: 'Vendor: mark wash in progress' })
  @ApiOkResponse({ description: 'Booking in progress' })
  async startJob(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<BookingResponse> {
    const booking = await this.bookingsService.vendorStartBooking(
      id,
      user.userId,
    );
    return this.bookingsService.toResponse(booking);
  }

  @Patch(':id/complete')
  @ApiOperation({
    summary:
      'Vendor: confirm wash completion (required before booking can close)',
  })
  @ApiOkResponse({ description: 'Vendor-confirmed completed booking' })
  async completeJob(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto?: VendorCompleteBookingDto,
  ): Promise<BookingResponse> {
    const booking = await this.bookingsService.vendorConfirmCompletion(
      id,
      user.userId,
      dto?.notes,
    );
    return this.bookingsService.toResponse(booking);
  }
}
