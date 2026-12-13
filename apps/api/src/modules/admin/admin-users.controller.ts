import {
  Body,
  Controller,
  Delete,
  Get,
  Optional,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiOkResponse,
  ApiTags,
  ApiQuery,
} from '@nestjs/swagger';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import { UsersService } from '../users/users.service';
import { PublicUserDto } from '../users/dto/public-user.dto';
import { BookingsService } from '../bookings/bookings.service';
import { AdminRebookDto } from '../bookings/dto/create-booking.dto';
import { AuditTrailService } from '../../common/audit/audit-trail.service';
import type { UpdateUserAdminDto, BookingResponse } from '@nexa/shared';

@ApiTags('admin')
@ApiBearerAuth('jwt')
@Controller('admin/users')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN', 'SUPER_ADMIN')
export class AdminUsersController {
  constructor(
    private readonly usersService: UsersService,
    private readonly bookingsService: BookingsService,
    @Optional() private readonly auditTrail?: AuditTrailService,
  ) {}

  @Get()
  @ApiOperation({ summary: 'Admin: list users with optional status filter' })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: ['all', 'active', 'inactive'],
  })
  @ApiOkResponse({ type: [PublicUserDto] })
  async findAll(
    @Query('status') status?: 'all' | 'active' | 'inactive',
  ): Promise<PublicUserDto[]> {
    const list = await this.usersService.findAllForAdmin(status);
    return list.map((u) => this.usersService.toPublic(u));
  }

  @Get(':id')
  @ApiOperation({ summary: 'Admin: get user details' })
  @ApiOkResponse({ type: PublicUserDto })
  async getUser(@Param('id') id: string): Promise<PublicUserDto> {
    const user = await this.usersService.findById(id);
    return this.usersService.toPublic(user);
  }

  @Get(':id/bookings')
  @ApiOperation({ summary: 'Admin: get bookings for a user' })
  @ApiOkResponse({ description: 'List of bookings' })
  async getUserBookings(@Param('id') id: string): Promise<BookingResponse[]> {
    // Make sure user exists
    await this.usersService.findById(id);
    const bookings = await this.bookingsService.findAllByUser(id);
    return bookings.map((b) => this.bookingsService.toResponse(b));
  }

  @Post(':id/rebook')
  @ApiOperation({
    summary: 'Admin: create/rebook a wash for a customer from their profile',
  })
  @ApiOkResponse({ description: 'New pending booking created for customer' })
  async rebookForUser(
    @CurrentUser() actor: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AdminRebookDto,
  ): Promise<BookingResponse> {
    await this.usersService.findById(id);
    const booking = await this.bookingsService.adminRebookForUser(id, dto);

    if (this.auditTrail) {
      await this.auditTrail.record(
        'BOOKING',
        booking.bookingId,
        'ADMIN_USER_REBOOK',
        null,
        {
          customerId: id,
          bookingTime: dto.bookingTime,
          sendPaymentLink: dto.sendPaymentLink !== false,
        },
        actor.userId,
      );
    }

    return this.bookingsService.toResponse(booking);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'Admin: update user role or display name' })
  @ApiOkResponse({ type: PublicUserDto })
  async updateUser(
    @Param('id') id: string,
    @Body() dto: UpdateUserAdminDto,
  ): Promise<PublicUserDto> {
    const updated = await this.usersService.adminUpdateUser(id, dto);
    return this.usersService.toPublic(updated);
  }

  @Delete(':id')
  @ApiOperation({ summary: 'Admin: delete a user' })
  @ApiOkResponse({ description: 'User deleted' })
  async deleteUser(@Param('id') id: string): Promise<void> {
    await this.usersService.deleteUser(id);
  }
}
