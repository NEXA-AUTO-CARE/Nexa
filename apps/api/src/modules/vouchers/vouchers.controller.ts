import { Body, Controller, Get, Post, Req, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiTags,
} from '@nestjs/swagger';
import type {
  BookingCheckoutPreviewResponse,
  CustomerCreditSummaryResponse,
  RedeemVoucherResponse,
} from '@nexa/shared';
import type { Request } from 'express';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import {
  BookingCheckoutPreviewDto,
  RedeemVoucherDto,
} from './dto/vouchers.dto';
import { VouchersService } from './vouchers.service';

@ApiTags('vouchers')
@ApiBearerAuth('jwt')
@Controller('vouchers')
@UseGuards(JwtAuthGuard)
export class VouchersController {
  constructor(private readonly vouchers: VouchersService) {}

  @Post('redeem')
  @ApiOperation({
    summary: 'Redeem a NEXA Care voucher code onto your account',
  })
  @ApiOkResponse({ description: 'Voucher activated and 6 credits granted' })
  async redeem(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: RedeemVoucherDto,
    @Req() req: Request,
  ): Promise<RedeemVoucherResponse> {
    const ip =
      (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() ||
      req.ip ||
      'unknown';
    return this.vouchers.redeemVoucher(user.userId, dto, ip);
  }

  @Get('my-credits')
  @ApiOperation({
    summary:
      'Get current customer NEXA Care credit balance, vouchers, and vehicle pace eligibility',
  })
  async getMyCredits(
    @CurrentUser() user: AuthenticatedUser,
  ): Promise<CustomerCreditSummaryResponse> {
    return this.vouchers.getCustomerCreditSummary(user.userId);
  }

  @Post('checkout-preview')
  @ApiOperation({
    summary:
      'Preview voucher credit & card split breakdown for selected vehicles and add-ons',
  })
  async previewCheckout(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: BookingCheckoutPreviewDto,
  ): Promise<BookingCheckoutPreviewResponse> {
    return this.vouchers.previewCheckout(user.userId, dto);
  }
}
