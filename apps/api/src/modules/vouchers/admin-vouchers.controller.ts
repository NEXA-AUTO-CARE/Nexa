import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { pickHttpUrl } from '../../config/configuration';
import type {
  CreditLedgerEntryResponse,
  PartnerResponse,
  PartnerUsageReportResponse,
  VoucherBatchResponse,
  VoucherResponse,
  VoucherStatus,
} from '@nexa/shared';
import type { Response } from 'express';
import { CurrentUser } from '../../common/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator';
import { Roles } from '../../common/decorators/roles.decorator';
import { JwtAuthGuard } from '../../common/guards/jwt-auth.guard';
import { RolesGuard } from '../../common/guards/roles.guard';
import {
  AdminAdjustCreditsDto,
  AdminDeactivateVoucherDto,
  AdminExtendExpiryDto,
  AdminReplaceVoucherDto,
  CreatePartnerDto,
  CreateVoucherBatchDto,
  UpdatePartnerDto,
} from './dto/vouchers.dto';
import { VouchersService } from './vouchers.service';

@ApiTags('admin')
@ApiBearerAuth('jwt')
@Controller('admin')
@UseGuards(JwtAuthGuard, RolesGuard)
@Roles('ADMIN', 'SUPER_ADMIN')
export class AdminVouchersController {
  constructor(
    private readonly vouchers: VouchersService,
    private readonly config: ConfigService,
  ) {}

  private getFrontendUrl(): string {
    const candidates = [
      this.config.get<string>('app.frontendUrl'),
      this.config.get<string>('FRONTEND_URL'),
      process.env.FRONTEND_URL,
      this.config.get<string>('app.webOrigin'),
      process.env.WEB_ORIGIN,
    ];

    for (const raw of candidates) {
      const resolved = pickHttpUrl(raw);
      if (resolved) return resolved;
    }

    return 'https://nexaautocare.com';
  }

  /* ---- Partners ---- */

  @Get('partners')
  @ApiOperation({ summary: 'Admin: list all partners' })
  async listPartners(): Promise<PartnerResponse[]> {
    return this.vouchers.findAllPartners();
  }

  @Post('partners')
  @ApiOperation({ summary: 'Admin: create a new partner' })
  async createPartner(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreatePartnerDto,
  ): Promise<PartnerResponse> {
    return this.vouchers.createPartner(dto, user.userId);
  }

  @Patch('partners/:id')
  @ApiOperation({ summary: 'Admin: update a partner' })
  async updatePartner(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdatePartnerDto,
  ): Promise<PartnerResponse> {
    return this.vouchers.updatePartner(id, dto, user.userId);
  }

  @Get('partners/:id/usage-report')
  @ApiOperation({ summary: 'Admin: monthly partner usage report' })
  async getPartnerUsageReport(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('month') month?: string,
  ): Promise<PartnerUsageReportResponse> {
    return this.vouchers.getPartnerUsageReport(id, month);
  }

  @Get('partners/:id/usage-report/excel')
  @ApiOperation({
    summary: 'Admin: export monthly partner usage report (Excel)',
  })
  async exportPartnerUsageExcel(
    @Param('id', ParseUUIDPipe) id: string,
    @Query('month') month: string | undefined,
    @Res() res: Response,
  ): Promise<void> {
    const { filename, buffer } = await this.vouchers.exportPartnerUsageExcel(
      id,
      month,
    );
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  }

  /* ---- Batches & Printable QR Exports ---- */

  @Get('vouchers/batches')
  @ApiOperation({ summary: 'Admin: list voucher batches' })
  async listBatches(): Promise<VoucherBatchResponse[]> {
    return this.vouchers.findAllBatches();
  }

  @Post('vouchers/batches')
  @ApiOperation({ summary: 'Admin: create a voucher batch and generate codes' })
  async createBatch(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateVoucherBatchDto,
  ): Promise<VoucherBatchResponse> {
    return this.vouchers.createBatch(dto, user.userId);
  }

  @Get('vouchers/batches/:id/csv')
  @ApiOperation({ summary: 'Admin: download batch codes & QR URLs as CSV' })
  async downloadBatchCsv(
    @Param('id', ParseUUIDPipe) id: string,
    @Res() res: Response,
  ): Promise<void> {
    const { filename, csv } = await this.vouchers.generateBatchCsv(
      id,
      this.getFrontendUrl(),
    );
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(csv);
  }

  @Get('vouchers/batches/:id/pdf')
  @ApiOperation({
    summary: 'Admin: download printable QR voucher sheet as PDF',
  })
  async downloadBatchPdf(
    @Param('id', ParseUUIDPipe) id: string,
    @Res() res: Response,
  ): Promise<void> {
    const { filename, buffer } = await this.vouchers.generateBatchPdfBuffer(
      id,
      this.getFrontendUrl(),
    );
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(buffer);
  }

  /* ---- Individual Vouchers & Audit Ledger ---- */

  @Get('vouchers')
  @ApiOperation({ summary: 'Admin: list/search vouchers' })
  async listVouchers(
    @Query('partnerId') partnerId?: string,
    @Query('status') status?: VoucherStatus,
    @Query('search') search?: string,
  ): Promise<VoucherResponse[]> {
    return this.vouchers.listVouchersAdmin({ partnerId, status, search });
  }

  @Get('vouchers/:id/ledger')
  @ApiOperation({ summary: 'Admin: view credit ledger for a voucher' })
  async getLedger(
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<CreditLedgerEntryResponse[]> {
    return this.vouchers.getVoucherLedger(id);
  }

  @Post('vouchers/:id/replace')
  @ApiOperation({ summary: 'Admin: replace a lost or damaged voucher code' })
  async replaceVoucher(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AdminReplaceVoucherDto,
  ): Promise<VoucherResponse> {
    return this.vouchers.replaceVoucher(id, dto, user.userId);
  }

  @Patch('vouchers/:id/deactivate')
  @ApiOperation({ summary: 'Admin: deactivate a voucher' })
  async deactivateVoucher(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AdminDeactivateVoucherDto,
  ): Promise<VoucherResponse> {
    return this.vouchers.deactivateVoucher(id, dto, user.userId);
  }

  @Post('vouchers/:id/adjust-credits')
  @ApiOperation({
    summary: 'Admin: adjust voucher credits with required reason',
  })
  async adjustCredits(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AdminAdjustCreditsDto,
  ): Promise<VoucherResponse> {
    return this.vouchers.adjustCredits(id, dto, user.userId);
  }

  @Patch('vouchers/:id/extend-expiry')
  @ApiOperation({
    summary: 'Admin: extend voucher expiry date with required reason',
  })
  async extendExpiry(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: AdminExtendExpiryDto,
  ): Promise<VoucherResponse> {
    return this.vouchers.extendExpiry(id, dto, user.userId);
  }
}
