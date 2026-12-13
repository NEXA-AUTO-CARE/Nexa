import * as crypto from 'crypto';
import {
  BadRequestException,
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { InjectRepository } from '@nestjs/typeorm';
import {
  BookingPaymentMethod,
  BookingStatus,
  CreditLedgerEvent,
  DEFAULT_CATEGORY_PRICES,
  DEFAULT_VOUCHER_SETTINGS,
  PartnerType,
  VOUCHER_CODE_ALPHABET,
  VOUCHER_DEFAULT_CREDITS,
  VOUCHER_EXPIRY_MONTHS,
  VOUCHER_SETTINGS_KEY,
  VoucherStatus,
  normalizeVehicleCategoryKey,
  resolveCategoryPrice,
  type BookingCheckoutPreviewResponse,
  type BookingCheckoutPreviewVehicleItem,
  type CreditLedgerEntryResponse,
  type CustomerCreditSummaryResponse,
  type PartnerExpiringVoucherRow,
  type PartnerResponse,
  type PartnerUsageConsentedCustomer,
  type PartnerUsageReportResponse,
  type RedeemVoucherResponse,
  type VehiclePaceEligibility,
  type VoucherBatchResponse,
  type VoucherResponse,
  type VoucherSettingsConfig,
} from '@nexa/shared';
import * as ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import * as QRCode from 'qrcode';
import { DataSource, EntityManager, In, Repository } from 'typeorm';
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
  AdminAdjustCreditsDto,
  AdminDeactivateVoucherDto,
  AdminExtendExpiryDto,
  AdminReplaceVoucherDto,
  BookingCheckoutPreviewDto,
  CreatePartnerDto,
  CreateVoucherBatchDto,
  RedeemVoucherDto,
  UpdatePartnerDto,
} from './dto/vouchers.dto';
import {
  VoucherActivatedEvent,
  VoucherLowBalanceEvent,
  VoucherWashCompletedEvent,
} from './events/voucher.events';

const STANDARD_TIERS = new Set(['small_car', 'family_car', 'large_suv_van']);
const TIER_LABELS: Record<string, string> = {
  small_car: 'Small Car',
  family_car: 'Family Car',
  large_suv_van: 'Large SUV / Van',
};

const RATE_LIMIT_MAX_ATTEMPTS = 5;
const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;

export function addMonthsUtc(date: Date, months: number): Date {
  const res = new Date(date.getTime());
  const originalDay = res.getUTCDate();
  res.setUTCMonth(res.getUTCMonth() + months);
  if (res.getUTCDate() !== originalDay) {
    res.setUTCDate(0);
  }
  return res;
}

export function normalizeVoucherCode(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

export function formatVoucherCode(normalized: string): string {
  if (normalized.length === 8) {
    return `${normalized.slice(0, 4)}-${normalized.slice(4, 8)}`;
  }
  return normalized;
}

export function generateRandomCode(length = 8): string {
  let raw = '';
  for (let i = 0; i < length; i++) {
    raw +=
      VOUCHER_CODE_ALPHABET[crypto.randomInt(VOUCHER_CODE_ALPHABET.length)];
  }
  return formatVoucherCode(raw);
}

@Injectable()
export class VouchersService {
  private readonly logger = new Logger(VouchersService.name);
  private readonly failedAttempts = new Map<
    string,
    { count: number; resetAt: number }
  >();

  constructor(
    @InjectRepository(Partner)
    private readonly partnerRepo: Repository<Partner>,
    @InjectRepository(VoucherBatch)
    private readonly batchRepo: Repository<VoucherBatch>,
    @InjectRepository(Voucher)
    private readonly voucherRepo: Repository<Voucher>,
    @InjectRepository(CreditLedgerEntry)
    private readonly ledgerRepo: Repository<CreditLedgerEntry>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
    @InjectRepository(Vehicle)
    private readonly vehicleRepo: Repository<Vehicle>,
    @InjectRepository(Booking)
    private readonly bookingRepo: Repository<Booking>,
    @InjectRepository(ServiceAddon)
    private readonly addonRepo: Repository<ServiceAddon>,
    private readonly dataSource: DataSource,
    private readonly settingsService: SettingsService,
    private readonly auditTrail: AuditTrailService,
    private readonly events: EventEmitter2,
  ) {}

  /* ---------------------------------------------------------------- */
  /*  Settings & Pricing Helpers                                       */
  /* ---------------------------------------------------------------- */

  async getVoucherSettings(): Promise<VoucherSettingsConfig> {
    try {
      const setting = await this.settingsService.findOne(VOUCHER_SETTINGS_KEY);
      if (setting?.value) {
        const parsed = JSON.parse(
          setting.value,
        ) as Partial<VoucherSettingsConfig>;
        return { ...DEFAULT_VOUCHER_SETTINGS, ...parsed };
      }
    } catch {
      // fallback to defaults
    }
    return { ...DEFAULT_VOUCHER_SETTINGS };
  }

  isStandardTier(vehicleType: string | null | undefined): boolean {
    if (!vehicleType) return false;
    const clean = vehicleType
      .toLowerCase()
      .trim()
      .replace(/[\s\-_]+/g, '_');
    if (
      clean === 'corporate_fleet' ||
      clean === 'custom' ||
      clean === 'oversized' ||
      clean === 'commercial_truck'
    ) {
      return false;
    }
    const key = normalizeVehicleCategoryKey(vehicleType);
    return STANDARD_TIERS.has(key);
  }

  async getTierBasePrice(sizeTier: string): Promise<number> {
    const key = normalizeVehicleCategoryKey(sizeTier);
    const fallback = DEFAULT_CATEGORY_PRICES[key] ?? 40;
    try {
      const setting = await this.settingsService.findOne('vehicle_categories');
      if (setting?.value) {
        const categories = JSON.parse(setting.value);
        const config = categories[key];
        if (config) {
          const price = resolveCategoryPrice(config);
          if (price > 0) return price;
        }
      }
    } catch {
      // ignore parse errors
    }
    return fallback;
  }

  async getBookingFee(): Promise<number> {
    try {
      const setting = await this.settingsService.findOne('booking_fee');
      if (setting?.value) {
        const parsed = parseFloat(setting.value);
        return Number.isNaN(parsed) ? 0 : parsed;
      }
    } catch {
      // ignore
    }
    return 0;
  }

  /* ---------------------------------------------------------------- */
  /*  Rate Limiting for Redemption Attempts                            */
  /* ---------------------------------------------------------------- */

  private assertNotRateLimited(keys: string[]): void {
    const now = Date.now();
    for (const key of keys) {
      const rec = this.failedAttempts.get(key);
      if (!rec) continue;
      if (now > rec.resetAt) {
        this.failedAttempts.delete(key);
        continue;
      }
      if (rec.count >= RATE_LIMIT_MAX_ATTEMPTS) {
        throw new HttpException(
          'Too many invalid voucher attempts. Please wait 15 minutes before trying again.',
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }
  }

  private recordFailedAttempt(keys: string[]): void {
    const now = Date.now();
    for (const key of keys) {
      const rec = this.failedAttempts.get(key);
      if (!rec || now > rec.resetAt) {
        this.failedAttempts.set(key, {
          count: 1,
          resetAt: now + RATE_LIMIT_WINDOW_MS,
        });
      } else {
        rec.count += 1;
      }
    }
  }

  private clearFailedAttempts(keys: string[]): void {
    for (const key of keys) {
      this.failedAttempts.delete(key);
    }
  }

  /* ---------------------------------------------------------------- */
  /*  Partners CRUD                                                    */
  /* ---------------------------------------------------------------- */

  async createPartner(
    dto: CreatePartnerDto,
    adminId: string,
  ): Promise<PartnerResponse> {
    const partner = this.partnerRepo.create({
      name: dto.name.trim(),
      partnerType: dto.partnerType ?? PartnerType.DEALER,
      contactName: dto.contactName?.trim() || null,
      contactEmail: dto.contactEmail?.trim().toLowerCase() || null,
      contactPhone: dto.contactPhone?.trim() || null,
      notes: dto.notes?.trim() || null,
      isActive: true,
      createdBy: adminId,
    });
    const saved = await this.partnerRepo.save(partner);
    await this.auditTrail.record(
      'PARTNER',
      saved.partnerId,
      'CREATE_PARTNER',
      null,
      { name: saved.name, partnerType: saved.partnerType },
      adminId,
    );
    return this.toPartnerResponse(saved, 0, 0);
  }

  async findAllPartners(): Promise<PartnerResponse[]> {
    const partners = await this.partnerRepo.find({
      order: { createdOn: 'DESC' },
    });
    const vouchers = await this.voucherRepo.find({
      select: ['partnerId', 'status'],
    });
    const issuedMap = new Map<string, number>();
    const activatedMap = new Map<string, number>();
    for (const v of vouchers) {
      issuedMap.set(v.partnerId, (issuedMap.get(v.partnerId) ?? 0) + 1);
      if (
        v.status === VoucherStatus.ACTIVATED ||
        v.status === VoucherStatus.EXPIRED
      ) {
        activatedMap.set(v.partnerId, (activatedMap.get(v.partnerId) ?? 0) + 1);
      }
    }
    return partners.map((p) =>
      this.toPartnerResponse(
        p,
        issuedMap.get(p.partnerId) ?? 0,
        activatedMap.get(p.partnerId) ?? 0,
      ),
    );
  }

  async updatePartner(
    partnerId: string,
    dto: UpdatePartnerDto,
    adminId: string,
  ): Promise<PartnerResponse> {
    const partner = await this.partnerRepo.findOne({ where: { partnerId } });
    if (!partner) throw new NotFoundException('Partner not found');
    const oldSnap = {
      name: partner.name,
      partnerType: partner.partnerType,
      isActive: partner.isActive,
    };
    if (dto.name !== undefined) partner.name = dto.name.trim();
    if (dto.partnerType !== undefined) partner.partnerType = dto.partnerType;
    if (dto.contactName !== undefined)
      partner.contactName = dto.contactName?.trim() || null;
    if (dto.contactEmail !== undefined)
      partner.contactEmail = dto.contactEmail?.trim().toLowerCase() || null;
    if (dto.contactPhone !== undefined)
      partner.contactPhone = dto.contactPhone?.trim() || null;
    if (dto.isActive !== undefined) partner.isActive = dto.isActive;
    if (dto.notes !== undefined) partner.notes = dto.notes?.trim() || null;
    partner.updatedBy = adminId;
    const saved = await this.partnerRepo.save(partner);
    await this.auditTrail.record(
      'PARTNER',
      partnerId,
      'UPDATE_PARTNER',
      oldSnap,
      {
        name: saved.name,
        partnerType: saved.partnerType,
        isActive: saved.isActive,
      },
      adminId,
    );
    return this.toPartnerResponse(saved);
  }

  private toPartnerResponse(
    p: Partner,
    vouchersIssued?: number,
    vouchersActivated?: number,
  ): PartnerResponse {
    return {
      partnerId: p.partnerId,
      name: p.name,
      partnerType: p.partnerType,
      contactName: p.contactName,
      contactEmail: p.contactEmail,
      contactPhone: p.contactPhone,
      isActive: p.isActive,
      notes: p.notes,
      createdAt: p.createdOn.toISOString(),
      vouchersIssued,
      vouchersActivated,
    };
  }

  /* ---------------------------------------------------------------- */
  /*  Voucher Batch Creation & QR Exports                              */
  /* ---------------------------------------------------------------- */

  async createBatch(
    dto: CreateVoucherBatchDto,
    adminId: string,
  ): Promise<VoucherBatchResponse> {
    const partner = await this.partnerRepo.findOne({
      where: { partnerId: dto.partnerId },
    });
    if (!partner) throw new NotFoundException('Partner not found');
    if (!partner.isActive) {
      throw new BadRequestException(
        'Cannot create batches for an inactive partner',
      );
    }

    const sizeTier = normalizeVehicleCategoryKey(dto.sizeTier);
    if (!STANDARD_TIERS.has(sizeTier)) {
      throw new BadRequestException(
        'Voucher sizeTier must be small_car, family_car, or large_suv_van',
      );
    }

    const creditsPerVoucher = dto.creditsPerVoucher ?? VOUCHER_DEFAULT_CREDITS;
    const batchCode = `BCH-${new Date().toISOString().slice(0, 7).replace('-', '')}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;

    const savedBatch = await this.dataSource.transaction(async (manager) => {
      const batch = manager.create(VoucherBatch, {
        batchCode,
        partnerId: partner.partnerId,
        sizeTier,
        quantity: dto.quantity,
        creditsPerVoucher,
        notes: dto.notes?.trim() || null,
        createdBy: adminId,
      });
      const insertedBatch = await manager.save(VoucherBatch, batch);

      const existingRows = await manager.find(Voucher, { select: ['code'] });
      const usedCodes = new Set(
        existingRows.map((v) => normalizeVoucherCode(v.code)),
      );

      const vouchersToInsert: Voucher[] = [];
      for (let i = 0; i < dto.quantity; i++) {
        let code = generateRandomCode(8);
        let normalized = normalizeVoucherCode(code);
        let guard = 0;
        while (usedCodes.has(normalized) && guard < 50) {
          code = generateRandomCode(8);
          normalized = normalizeVoucherCode(code);
          guard++;
        }
        if (usedCodes.has(normalized)) {
          throw new ConflictException('Failed to generate unique voucher code');
        }
        usedCodes.add(normalized);

        vouchersToInsert.push(
          manager.create(Voucher, {
            code,
            batchId: insertedBatch.batchId,
            partnerId: partner.partnerId,
            sizeTier,
            creditsTotal: creditsPerVoucher,
            status: VoucherStatus.ISSUED,
            createdBy: adminId,
          }),
        );
      }

      await manager.save(Voucher, vouchersToInsert);
      return insertedBatch;
    });

    await this.auditTrail.record(
      'VOUCHER_BATCH',
      savedBatch.batchId,
      'CREATE_BATCH',
      null,
      {
        batchCode: savedBatch.batchCode,
        partnerId: partner.partnerId,
        sizeTier,
        quantity: dto.quantity,
        creditsPerVoucher,
      },
      adminId,
    );

    return {
      batchId: savedBatch.batchId,
      batchCode: savedBatch.batchCode,
      partnerId: partner.partnerId,
      partnerName: partner.name,
      sizeTier,
      quantity: dto.quantity,
      creditsPerVoucher,
      notes: savedBatch.notes,
      createdAt: savedBatch.createdOn.toISOString(),
      activatedCount: 0,
    };
  }

  async findAllBatches(): Promise<VoucherBatchResponse[]> {
    const batches = await this.batchRepo.find({
      relations: ['partner'],
      order: { createdOn: 'DESC' },
    });
    const vouchers = await this.voucherRepo.find({
      select: ['batchId', 'status'],
    });
    const activatedByBatch = new Map<string, number>();
    for (const v of vouchers) {
      if (
        v.status === VoucherStatus.ACTIVATED ||
        v.status === VoucherStatus.EXPIRED
      ) {
        activatedByBatch.set(
          v.batchId,
          (activatedByBatch.get(v.batchId) ?? 0) + 1,
        );
      }
    }

    return batches.map((b) => ({
      batchId: b.batchId,
      batchCode: b.batchCode,
      partnerId: b.partnerId,
      partnerName: b.partner?.name ?? 'Unknown Partner',
      sizeTier: b.sizeTier,
      quantity: b.quantity,
      creditsPerVoucher: b.creditsPerVoucher,
      notes: b.notes,
      createdAt: b.createdOn.toISOString(),
      activatedCount: activatedByBatch.get(b.batchId) ?? 0,
    }));
  }

  async generateBatchCsv(
    batchId: string,
    frontendUrl: string,
  ): Promise<{
    filename: string;
    csv: string;
  }> {
    const batch = await this.batchRepo.findOne({
      where: { batchId },
      relations: ['partner'],
    });
    if (!batch) throw new NotFoundException('Voucher batch not found');

    const vouchers = await this.voucherRepo.find({
      where: { batchId },
      order: { createdOn: 'ASC' },
    });

    const baseUrl = frontendUrl.replace(/\/$/, '');
    const escape = (val: string) => `"${val.replace(/"/g, '""')}"`;
    const headers = [
      'Batch Code',
      'Partner',
      'Size Tier',
      'Voucher Code',
      'Credits',
      'Status',
      'QR Activation URL',
    ];
    const rows = vouchers.map((v) =>
      [
        batch.batchCode,
        batch.partner?.name ?? '',
        TIER_LABELS[v.sizeTier] ?? v.sizeTier,
        v.code,
        String(v.creditsTotal),
        v.status,
        `${baseUrl}/redeem?code=${encodeURIComponent(v.code)}`,
      ]
        .map(escape)
        .join(','),
    );
    return {
      filename: `${batch.batchCode}-vouchers.csv`,
      csv: [headers.map(escape).join(','), ...rows].join('\n'),
    };
  }

  async generateBatchPdfBuffer(
    batchId: string,
    frontendUrl: string,
  ): Promise<{ filename: string; buffer: Buffer }> {
    const batch = await this.batchRepo.findOne({
      where: { batchId },
      relations: ['partner'],
    });
    if (!batch) throw new NotFoundException('Voucher batch not found');

    const vouchers = await this.voucherRepo.find({
      where: { batchId },
      order: { createdOn: 'ASC' },
    });

    const baseUrl = frontendUrl.replace(/\/$/, '');
    const qrBuffers = await Promise.all(
      vouchers.map((v) =>
        QRCode.toBuffer(
          `${baseUrl}/redeem?code=${encodeURIComponent(v.code)}`,
          {
            type: 'png',
            width: 180,
            margin: 1,
          },
        ),
      ),
    );

    const buffer = await new Promise<Buffer>((resolve, reject) => {
      const doc = new PDFDocument({ size: 'A4', margin: 36 });
      const chunks: Buffer[] = [];
      doc.on('data', (c: Buffer) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      const pageWidth = doc.page.width - 72;
      const cols = 2;
      const rowsPerPage = 4;
      const cardsPerPage = cols * rowsPerPage;
      const gap = 14;
      const cardW = (pageWidth - gap) / cols;
      const cardH = 168;
      const tierLabel = TIER_LABELS[batch.sizeTier] ?? batch.sizeTier;

      vouchers.forEach((v, idx) => {
        if (idx > 0 && idx % cardsPerPage === 0) {
          doc.addPage();
        }
        const pageIdx = idx % cardsPerPage;
        const col = pageIdx % cols;
        const row = Math.floor(pageIdx / cols);
        const x = 36 + col * (cardW + gap);
        const y = 36 + row * (cardH + gap);

        doc
          .roundedRect(x, y, cardW, cardH, 8)
          .lineWidth(1)
          .strokeColor('#CBD5E1')
          .stroke();

        // Header bar
        doc.roundedRect(x, y, cardW, 30, 8).fillColor('#0B192C').fill();
        doc
          .font('Helvetica-Bold')
          .fontSize(10)
          .fillColor('#66FFD1')
          .text('NEXA CARE VOUCHER', x + 12, y + 10, {
            width: cardW - 24,
          });

        // QR Code
        doc.image(qrBuffers[idx], x + cardW - 96, y + 40, {
          width: 82,
          height: 82,
        });

        // Details
        doc
          .font('Helvetica-Bold')
          .fontSize(9.5)
          .fillColor('#0B192C')
          .text(batch.partner?.name ?? 'NEXA Partner', x + 12, y + 42, {
            width: cardW - 116,
            ellipsis: true,
          });

        doc
          .font('Helvetica')
          .fontSize(8.5)
          .fillColor('#475569')
          .text(`Tier: ${tierLabel}`, x + 12, y + 58, {
            width: cardW - 116,
          })
          .text(`${v.creditsTotal} Basic Washes (6 for 5)`, x + 12, y + 72, {
            width: cardW - 116,
          })
          .text('Valid 9 months from activation', x + 12, y + 86, {
            width: cardW - 116,
          });

        // Code box
        doc
          .roundedRect(x + 12, y + 114, cardW - 120, 28, 5)
          .fillColor('#F1F5F9')
          .fill();
        doc
          .font('Courier-Bold')
          .fontSize(12)
          .fillColor('#0F172A')
          .text(v.code, x + 12, y + 122, {
            width: cardW - 120,
            align: 'center',
          });

        doc
          .font('Helvetica')
          .fontSize(7)
          .fillColor('#64748B')
          .text(`Scan QR or enter code at ${baseUrl}/redeem`, x + 12, y + 148, {
            width: cardW - 24,
          });
      });

      doc.end();
    });

    return {
      filename: `${batch.batchCode}-qr-vouchers.pdf`,
      buffer,
    };
  }

  /* ---------------------------------------------------------------- */
  /*  Customer Redemption                                              */
  /* ---------------------------------------------------------------- */

  async redeemVoucher(
    userId: string,
    dto: RedeemVoucherDto,
    clientIp = 'unknown',
  ): Promise<RedeemVoucherResponse> {
    const rateKeys = [`user:${userId}`, `ip:${clientIp}`];
    this.assertNotRateLimited(rateKeys);

    const normalized = normalizeVoucherCode(dto.code);
    if (normalized.length < 8) {
      this.recordFailedAttempt(rateKeys);
      throw new BadRequestException('Invalid voucher code format');
    }

    const result = await this.dataSource.transaction(async (manager) => {
      const voucher = await manager
        .createQueryBuilder(Voucher, 'v')
        .setLock('pessimistic_write')
        .where("REPLACE(UPPER(v.code), '-', '') = :normalized", { normalized })
        .getOne();

      if (!voucher) {
        this.recordFailedAttempt(rateKeys);
        throw new NotFoundException('Voucher code not found');
      }

      if (voucher.status === VoucherStatus.DEACTIVATED) {
        this.recordFailedAttempt(rateKeys);
        throw new BadRequestException('This voucher has been deactivated');
      }
      if (voucher.status === VoucherStatus.REPLACED) {
        this.recordFailedAttempt(rateKeys);
        throw new BadRequestException(
          'This voucher code has been replaced with a newer code',
        );
      }
      if (voucher.status === VoucherStatus.EXPIRED) {
        this.recordFailedAttempt(rateKeys);
        throw new BadRequestException('This voucher has expired');
      }
      if (voucher.status !== VoucherStatus.ISSUED) {
        this.recordFailedAttempt(rateKeys);
        throw new ConflictException(
          'This voucher code has already been redeemed',
        );
      }

      const customer = await manager.findOne(User, { where: { userId } });
      if (!customer) throw new NotFoundException('Customer account not found');

      const now = new Date();
      const expiresAt = addMonthsUtc(now, VOUCHER_EXPIRY_MONTHS);

      voucher.status = VoucherStatus.ACTIVATED;
      voucher.activatedByUserId = userId;
      voucher.activatedAt = now;
      voucher.expiresAt = expiresAt;
      voucher.updatedBy = userId;
      await manager.save(Voucher, voucher);

      const ledgerEntry = manager.create(CreditLedgerEntry, {
        voucherId: voucher.voucherId,
        userId,
        event: CreditLedgerEvent.GRANTED,
        amount: voucher.creditsTotal,
        reason: 'Voucher activated by customer',
        actorId: userId,
      });
      await manager.save(CreditLedgerEntry, ledgerEntry);

      if (!customer.referredPartnerId) {
        customer.referredPartnerId = voucher.partnerId;
      }
      if (dto.partnerConsent) {
        customer.partnerConsent = true;
        customer.partnerConsentAt = now;
      }
      await manager.save(User, customer);

      return { voucher, customer, expiresAt };
    });

    this.clearFailedAttempts(rateKeys);

    const summary = await this.getCustomerCreditSummary(userId);
    const fullVoucher =
      summary.vouchers.find((v) => v.voucherId === result.voucher.voucherId) ??
      this.mapVoucherResponse(result.voucher, []);

    this.events.emit(
      VoucherActivatedEvent.EVENT_NAME,
      new VoucherActivatedEvent(
        result.voucher,
        result.customer,
        result.voucher.creditsTotal,
      ),
    );

    return {
      voucher: fullVoucher,
      creditsAdded: result.voucher.creditsTotal,
      totalAvailableCredits: summary.totalAvailableCredits,
      expiresAt: result.expiresAt.toISOString(),
    };
  }

  /* ---------------------------------------------------------------- */
  /*  Customer Credit Balance, Pace & Checkout Preview                 */
  /* ---------------------------------------------------------------- */

  async getCustomerCreditSummary(
    userId: string,
  ): Promise<CustomerCreditSummaryResponse> {
    const settings = await this.getVoucherSettings();
    const now = new Date();

    const vouchers = await this.voucherRepo.find({
      where: { activatedByUserId: userId },
      relations: ['partner', 'batch'],
      order: { expiresAt: 'ASC', activatedAt: 'ASC' },
    });

    const voucherIds = vouchers.map((v) => v.voucherId);
    const entries =
      voucherIds.length > 0
        ? await this.ledgerRepo.find({
            where: { voucherId: In(voucherIds) },
            order: { createdOn: 'ASC' },
          })
        : [];

    const entriesByVoucher = new Map<string, CreditLedgerEntry[]>();
    for (const e of entries) {
      const arr = entriesByVoucher.get(e.voucherId) ?? [];
      arr.push(e);
      entriesByVoucher.set(e.voucherId, arr);
    }

    const mappedVouchers = vouchers.map((v) =>
      this.mapVoucherResponse(v, entriesByVoucher.get(v.voucherId) ?? []),
    );

    const validActive = mappedVouchers.filter(
      (v) =>
        v.status === VoucherStatus.ACTIVATED &&
        (!v.expiresAt || new Date(v.expiresAt) > now) &&
        v.creditsRemaining > 0,
    );

    const totalAvailableCredits = validActive.reduce(
      (sum, v) => sum + v.creditsRemaining,
      0,
    );
    const totalReservedCredits = mappedVouchers
      .filter((v) => v.status === VoucherStatus.ACTIVATED)
      .reduce((sum, v) => sum + v.creditsReserved, 0);

    const earliestExpiry =
      validActive.find((v) => !!v.expiresAt)?.expiresAt ?? null;

    const vehicles = await this.vehicleRepo.find({
      where: { ownerId: userId },
      order: { createdOn: 'DESC' },
    });

    const vehicleEligibility: VehiclePaceEligibility[] = await Promise.all(
      vehicles.map((veh) =>
        this.evaluateVehiclePaceEligibility(
          this.dataSource.manager,
          veh,
          now,
          settings.paceLimitDays,
        ),
      ),
    );

    return {
      totalAvailableCredits,
      totalReservedCredits,
      earliestExpiry,
      vouchers: mappedVouchers,
      vehicleEligibility,
      paceLimitDays: settings.paceLimitDays,
      maxVehiclesPerAccount: settings.maxVehiclesPerAccount,
      maxVehiclesPerVisit: settings.maxVehiclesPerVisit,
    };
  }

  async evaluateVehiclePaceEligibility(
    manager: EntityManager,
    vehicle: Vehicle,
    targetBookingTime: Date,
    paceLimitDays: number,
    excludeBookingId?: string,
  ): Promise<VehiclePaceEligibility> {
    const windowMs = paceLimitDays * 24 * 60 * 60 * 1000;
    const targetMs = targetBookingTime.getTime();

    let blockingDate: Date | null = null;
    if (vehicle.lastCreditWashAt) {
      const diff = Math.abs(targetMs - vehicle.lastCreditWashAt.getTime());
      if (diff < windowMs) {
        blockingDate = vehicle.lastCreditWashAt;
      }
    }

    const activeCreditBookings = await manager
      .createQueryBuilder(Booking, 'b')
      .where('b.vehicleId = :vehicleId', { vehicleId: vehicle.vehicleId })
      .andWhere('b.status != :cancelled', {
        cancelled: BookingStatus.CANCELLED,
      })
      .andWhere('(b.creditsUsed > 0 OR b.paymentMethod IN (:...methods))', {
        methods: [BookingPaymentMethod.CREDIT, BookingPaymentMethod.SPLIT],
      })
      .getMany();

    for (const b of activeCreditBookings) {
      if (excludeBookingId && b.bookingId === excludeBookingId) continue;
      // Ignore abandoned pending split card checkouts older than 1 hour? No — pending split has creditsUsed === 0 until paid!
      // Only enforce pace on confirmed/reserved credit bookings (creditsUsed > 0) or completed bookings.
      if (b.creditsUsed <= 0) continue;
      const diff = Math.abs(targetMs - b.bookingTime.getTime());
      if (diff < windowMs) {
        if (!blockingDate || b.bookingTime > blockingDate) {
          blockingDate = b.bookingTime;
        }
      }
    }

    if (blockingDate) {
      const nextEligible = new Date(blockingDate.getTime() + windowMs);
      return {
        vehicleId: vehicle.vehicleId,
        eligible: false,
        lastCreditWashAt: vehicle.lastCreditWashAt?.toISOString() ?? null,
        nextEligibleAt: nextEligible.toISOString(),
        blockingReason: `Pace limit: 1 credit wash per vehicle every ${paceLimitDays} days. Next eligible on ${nextEligible.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}.`,
      };
    }

    return {
      vehicleId: vehicle.vehicleId,
      eligible: true,
      lastCreditWashAt: vehicle.lastCreditWashAt?.toISOString() ?? null,
      nextEligibleAt: null,
      blockingReason: null,
    };
  }

  async previewCheckout(
    userId: string,
    dto: BookingCheckoutPreviewDto,
  ): Promise<BookingCheckoutPreviewResponse> {
    const settings = await this.getVoucherSettings();
    const targetTime = new Date(dto.bookingTime);
    if (Number.isNaN(targetTime.getTime())) {
      throw new BadRequestException('Invalid bookingTime');
    }

    const vehicles =
      dto.vehicleIds.length > 0
        ? await this.vehicleRepo.find({
            where: { vehicleId: In(dto.vehicleIds), ownerId: userId },
          })
        : [];
    const vehicleById = new Map(vehicles.map((v) => [v.vehicleId, v]));

    const allAddonIds = Array.from(
      new Set(Object.values(dto.addonIdsByVehicle ?? {}).flat()),
    );
    const addons =
      allAddonIds.length > 0
        ? await this.addonRepo.find({
            where: { addonId: In(allAddonIds), isActive: true },
          })
        : [];
    const addonById = new Map(addons.map((a) => [a.addonId, a]));

    const summary = await this.getCustomerCreditSummary(userId);
    const now = new Date();
    const activeVouchers = summary.vouchers
      .filter(
        (v) =>
          v.status === VoucherStatus.ACTIVATED &&
          (!v.expiresAt || new Date(v.expiresAt) > now) &&
          v.creditsRemaining > 0,
      )
      .map((v) => ({ ...v, simulatedLeft: v.creditsRemaining }));

    const bookingFee = await this.getBookingFee();
    const exceedsVisitVehicleLimit =
      dto.vehicleIds.length > settings.maxVehiclesPerVisit;

    const previewItems: BookingCheckoutPreviewVehicleItem[] = [];
    let requiresCustomInvoice = false;
    let totalCardIfCredit = 0;
    let totalCardIfCardOnly = 0;
    let creditsRequired = 0;

    for (let i = 0; i < dto.vehicleIds.length; i++) {
      const vid = dto.vehicleIds[i];
      const vehicle = vehicleById.get(vid);
      if (!vehicle) {
        throw new NotFoundException(`Vehicle ${vid} not found`);
      }

      const isStandard = this.isStandardTier(vehicle.vehicleType);
      const baseWashPrice = isStandard
        ? await this.getTierBasePrice(vehicle.vehicleType)
        : 0;
      const vehAddons = (dto.addonIdsByVehicle?.[vid] ?? [])
        .map((id) => addonById.get(id))
        .filter((a): a is ServiceAddon => !!a);
      const addonsTotal = vehAddons.reduce(
        (sum, a) => sum + parseFloat(a.price),
        0,
      );

      if (!isStandard) {
        requiresCustomInvoice = true;
      }

      const cardOnlyForVeh =
        baseWashPrice + addonsTotal + (i === 0 ? bookingFee : 0);
      totalCardIfCardOnly += cardOnlyForVeh;

      let creditApplicable = false;
      let creditReasonBlocked: string | null = null;
      let chosenVoucher: (typeof activeVouchers)[number] | undefined;
      let tierDiff = 0;

      if (!isStandard) {
        creditReasonBlocked =
          'Vehicle exceeds standard tiers — custom invoice request required.';
      } else if (exceedsVisitVehicleLimit) {
        creditReasonBlocked = `Maximum ${settings.maxVehiclesPerVisit} vehicles allowed per credit visit.`;
      } else {
        const pace = await this.evaluateVehiclePaceEligibility(
          this.dataSource.manager,
          vehicle,
          targetTime,
          settings.paceLimitDays,
        );
        if (!pace.eligible) {
          creditReasonBlocked = pace.blockingReason;
        } else {
          chosenVoucher = activeVouchers.find((v) => v.simulatedLeft > 0);
          if (!chosenVoucher) {
            creditReasonBlocked = 'No valid wash credits remaining.';
          } else {
            chosenVoucher.simulatedLeft -= 1;
            creditApplicable = true;
            creditsRequired += 1;
            const voucherTierPrice = await this.getTierBasePrice(
              chosenVoucher.sizeTier,
            );
            tierDiff = Math.max(
              0,
              Math.round((baseWashPrice - voucherTierPrice) * 100) / 100,
            );
          }
        }
      }

      const cardIfCredit = creditApplicable
        ? Math.round((addonsTotal + tierDiff) * 100) / 100
        : cardOnlyForVeh;
      totalCardIfCredit += cardIfCredit;

      previewItems.push({
        vehicleId: vehicle.vehicleId,
        vehicleSummary: `${vehicle.make} ${vehicle.model} (${vehicle.registrationNumber})`,
        vehicleType: vehicle.vehicleType,
        isStandardTier: isStandard,
        baseWashPrice,
        addonsTotal,
        creditApplicable,
        creditReasonBlocked,
        voucherId: chosenVoucher?.voucherId ?? null,
        voucherSizeTier: chosenVoucher?.sizeTier ?? null,
        tierDifferenceAmount: tierDiff,
        cardAmountIfCredit: cardIfCredit,
        cardAmountIfCardOnly: cardOnlyForVeh,
        requiresCustomInvoice: !isStandard,
      });
    }

    const allEligibleForCredit =
      previewItems.length > 0 &&
      previewItems.every((item) => item.creditApplicable) &&
      !exceedsVisitVehicleLimit &&
      !requiresCustomInvoice;

    const recommendedPaymentMethod = !allEligibleForCredit
      ? BookingPaymentMethod.CARD
      : totalCardIfCredit > 0
        ? BookingPaymentMethod.SPLIT
        : BookingPaymentMethod.CREDIT;

    return {
      hasValidCredits:
        summary.totalAvailableCredits > 0 && allEligibleForCredit,
      totalAvailableCredits: summary.totalAvailableCredits,
      earliestExpiry: summary.earliestExpiry,
      recommendedPaymentMethod,
      maxVehiclesPerVisit: settings.maxVehiclesPerVisit,
      exceedsVisitVehicleLimit,
      requiresCustomInvoice,
      vehicles: previewItems,
      totalCardIfCredit: Math.round(totalCardIfCredit * 100) / 100,
      totalCardIfCardOnly: Math.round(totalCardIfCardOnly * 100) / 100,
      bookingFeeIfCardOnly: bookingFee,
      creditsRequired: allEligibleForCredit ? creditsRequired : 0,
    };
  }

  /* ---------------------------------------------------------------- */
  /*  Transactional Credit Operations (Bookings / Payments)            */
  /* ---------------------------------------------------------------- */

  async allocateAndReserveCredit(
    manager: EntityManager,
    params: {
      userId: string;
      vehicle: Vehicle;
      bookingId: string;
      bookingTime: Date;
    },
  ): Promise<{
    voucher: Voucher;
    voucherTierPrice: number;
    vehicleTierPrice: number;
    tierDifferenceAmount: number;
    voucherCreditValue: number;
  }> {
    if (!this.isStandardTier(params.vehicle.vehicleType)) {
      throw new BadRequestException(
        'Vehicles larger than standard tiers require a custom invoice and cannot use voucher credits',
      );
    }

    const settings = await this.getVoucherSettings();
    const pace = await this.evaluateVehiclePaceEligibility(
      manager,
      params.vehicle,
      params.bookingTime,
      settings.paceLimitDays,
      params.bookingId,
    );
    if (!pace.eligible) {
      throw new BadRequestException(
        pace.blockingReason ??
          `Pace limit: only 1 credit wash per vehicle every ${settings.paceLimitDays} days`,
      );
    }

    const now = new Date();
    const candidates = await manager
      .createQueryBuilder(Voucher, 'v')
      .setLock('pessimistic_write')
      .where('v.activatedByUserId = :userId', { userId: params.userId })
      .andWhere('v.status = :status', { status: VoucherStatus.ACTIVATED })
      .andWhere('(v.expiresAt IS NULL OR v.expiresAt > :now)', { now })
      .orderBy('v.expiresAt', 'ASC', 'NULLS LAST')
      .addOrderBy('v.activatedAt', 'ASC')
      .getMany();

    if (candidates.length === 0) {
      throw new BadRequestException(
        'No active non-expired voucher credits available',
      );
    }

    let chosen: Voucher | null = null;
    for (const v of candidates) {
      const entries = await manager.find(CreditLedgerEntry, {
        where: { voucherId: v.voucherId },
      });
      const available = entries.reduce((sum, e) => sum + e.amount, 0);
      if (available >= 1) {
        chosen = v;
        break;
      }
    }

    if (!chosen) {
      throw new BadRequestException(
        'No wash credits remaining on your account',
      );
    }

    const entry = manager.create(CreditLedgerEntry, {
      voucherId: chosen.voucherId,
      userId: params.userId,
      bookingId: params.bookingId,
      vehicleId: params.vehicle.vehicleId,
      event: CreditLedgerEvent.RESERVED,
      amount: -1,
      reason: 'Credit reserved for confirmed booking',
      actorId: params.userId,
    });
    await manager.save(CreditLedgerEntry, entry);

    const voucherTierPrice = await this.getTierBasePrice(chosen.sizeTier);
    const vehicleTierPrice = await this.getTierBasePrice(
      params.vehicle.vehicleType,
    );
    const tierDifferenceAmount = Math.max(
      0,
      Math.round((vehicleTierPrice - voucherTierPrice) * 100) / 100,
    );
    const voucherCreditValue = Math.min(vehicleTierPrice, voucherTierPrice);

    return {
      voucher: chosen,
      voucherTierPrice,
      vehicleTierPrice,
      tierDifferenceAmount,
      voucherCreditValue,
    };
  }

  async markCreditUsed(
    manager: EntityManager,
    booking: Booking,
  ): Promise<void> {
    if (!booking.voucherId || booking.creditsUsed <= 0) return;

    const existingFinal = await manager.findOne(CreditLedgerEntry, {
      where: [
        { bookingId: booking.bookingId, event: CreditLedgerEvent.USED },
        { bookingId: booking.bookingId, event: CreditLedgerEvent.RELEASED },
      ],
    });
    if (existingFinal) return;

    await manager.save(
      CreditLedgerEntry,
      manager.create(CreditLedgerEntry, {
        voucherId: booking.voucherId,
        userId: booking.userId,
        bookingId: booking.bookingId,
        vehicleId: booking.vehicleId,
        event: CreditLedgerEvent.USED,
        amount: 0,
        reason: 'Wash completed',
        actorId: booking.vendorId ?? booking.userId,
      }),
    );

    await manager.update(
      Vehicle,
      { vehicleId: booking.vehicleId },
      { lastCreditWashAt: booking.bookingTime },
    );

    const customer = await manager.findOne(User, {
      where: { userId: booking.userId },
    });
    if (customer) {
      const remaining = await this.getTotalRemainingCreditsTx(
        manager,
        booking.userId,
      );
      this.events.emit(
        VoucherWashCompletedEvent.EVENT_NAME,
        new VoucherWashCompletedEvent(
          customer,
          booking.bookingReference,
          remaining,
        ),
      );
      if (remaining === 1 || remaining === 2) {
        this.events.emit(
          VoucherLowBalanceEvent.EVENT_NAME,
          new VoucherLowBalanceEvent(customer, remaining),
        );
      }
    }
  }

  async releaseReservedCredit(
    manager: EntityManager,
    booking: Booking,
    reason: string,
    actorId?: string,
  ): Promise<boolean> {
    if (!booking.voucherId || booking.creditsUsed <= 0) return false;

    const reserved = await manager.findOne(CreditLedgerEntry, {
      where: {
        bookingId: booking.bookingId,
        event: CreditLedgerEvent.RESERVED,
      },
    });
    if (!reserved) return false;

    const alreadySettled = await manager.findOne(CreditLedgerEntry, {
      where: [
        { bookingId: booking.bookingId, event: CreditLedgerEvent.RELEASED },
        { bookingId: booking.bookingId, event: CreditLedgerEvent.USED },
      ],
    });
    if (alreadySettled) return false;

    await manager.save(
      CreditLedgerEntry,
      manager.create(CreditLedgerEntry, {
        voucherId: booking.voucherId,
        userId: booking.userId,
        bookingId: booking.bookingId,
        vehicleId: booking.vehicleId,
        event: CreditLedgerEvent.RELEASED,
        amount: 1,
        reason,
        actorId: actorId ?? booking.userId,
      }),
    );

    return true;
  }

  async forfeitReservedCredit(
    manager: EntityManager,
    booking: Booking,
    reason: string,
    actorId?: string,
  ): Promise<boolean> {
    if (!booking.voucherId || booking.creditsUsed <= 0) return false;

    const alreadySettled = await manager.findOne(CreditLedgerEntry, {
      where: [
        { bookingId: booking.bookingId, event: CreditLedgerEvent.RELEASED },
        { bookingId: booking.bookingId, event: CreditLedgerEvent.USED },
      ],
    });
    if (alreadySettled) return false;

    await manager.save(
      CreditLedgerEntry,
      manager.create(CreditLedgerEntry, {
        voucherId: booking.voucherId,
        userId: booking.userId,
        bookingId: booking.bookingId,
        vehicleId: booking.vehicleId,
        event: CreditLedgerEvent.USED,
        amount: 0,
        reason,
        actorId: actorId ?? booking.userId,
      }),
    );
    return true;
  }

  private async getTotalRemainingCreditsTx(
    manager: EntityManager,
    userId: string,
  ): Promise<number> {
    const now = new Date();
    const activeVouchers = await manager
      .createQueryBuilder(Voucher, 'v')
      .where('v.activatedByUserId = :userId', { userId })
      .andWhere('v.status = :status', { status: VoucherStatus.ACTIVATED })
      .andWhere('(v.expiresAt IS NULL OR v.expiresAt > :now)', { now })
      .getMany();
    if (activeVouchers.length === 0) return 0;

    const rows = await manager
      .createQueryBuilder(CreditLedgerEntry, 'e')
      .select('COALESCE(SUM(e.amount), 0)', 'total')
      .where('e.voucherId IN (:...ids)', {
        ids: activeVouchers.map((v) => v.voucherId),
      })
      .getRawOne<{ total: string }>();

    return Math.max(0, parseInt(rows?.total ?? '0', 10));
  }

  /* ---------------------------------------------------------------- */
  /*  Admin Voucher Management & Audit                                 */
  /* ---------------------------------------------------------------- */

  async listVouchersAdmin(filters?: {
    partnerId?: string;
    status?: VoucherStatus;
    search?: string;
  }): Promise<VoucherResponse[]> {
    const qb = this.voucherRepo
      .createQueryBuilder('v')
      .leftJoinAndSelect('v.partner', 'partner')
      .leftJoinAndSelect('v.batch', 'batch')
      .leftJoinAndSelect('v.activatedBy', 'activatedBy')
      .orderBy('v.createdOn', 'DESC');

    if (filters?.partnerId) {
      qb.andWhere('v.partnerId = :partnerId', { partnerId: filters.partnerId });
    }
    if (filters?.status) {
      qb.andWhere('v.status = :status', { status: filters.status });
    }
    if (filters?.search) {
      const q = `%${filters.search.trim().toLowerCase()}%`;
      qb.andWhere(
        "(LOWER(v.code) LIKE :q OR LOWER(COALESCE(activatedBy.displayName, '')) LIKE :q OR LOWER(COALESCE(activatedBy.email, '')) LIKE :q OR LOWER(partner.name) LIKE :q)",
        { q },
      );
    }

    const vouchers = await qb.getMany();
    const ids = vouchers.map((v) => v.voucherId);
    const entries =
      ids.length > 0
        ? await this.ledgerRepo.find({ where: { voucherId: In(ids) } })
        : [];
    const byVoucher = new Map<string, CreditLedgerEntry[]>();
    for (const e of entries) {
      const arr = byVoucher.get(e.voucherId) ?? [];
      arr.push(e);
      byVoucher.set(e.voucherId, arr);
    }

    return vouchers.map((v) =>
      this.mapVoucherResponse(v, byVoucher.get(v.voucherId) ?? []),
    );
  }

  async getVoucherLedger(
    voucherId: string,
  ): Promise<CreditLedgerEntryResponse[]> {
    const voucher = await this.voucherRepo.findOne({ where: { voucherId } });
    if (!voucher) throw new NotFoundException('Voucher not found');

    const entries = await this.ledgerRepo.find({
      where: { voucherId },
      relations: ['booking', 'vehicle'],
      order: { createdOn: 'DESC' },
    });

    return entries.map((e) => ({
      entryId: e.entryId,
      voucherId: e.voucherId,
      voucherCode: voucher.code,
      userId: e.userId,
      bookingId: e.bookingId,
      bookingReference: e.booking?.bookingReference ?? null,
      vehicleId: e.vehicleId,
      vehicleSummary: e.vehicle
        ? `${e.vehicle.make} ${e.vehicle.model} (${e.vehicle.registrationNumber})`
        : null,
      event: e.event,
      amount: e.amount,
      reason: e.reason,
      actorId: e.actorId,
      createdAt: e.createdOn.toISOString(),
    }));
  }

  async replaceVoucher(
    voucherId: string,
    dto: AdminReplaceVoucherDto,
    adminId: string,
  ): Promise<VoucherResponse> {
    if (!dto.reason?.trim()) {
      throw new BadRequestException(
        'A reason is required to replace a voucher',
      );
    }

    const { replacement } = await this.dataSource.transaction(
      async (manager) => {
        const oldVoucher = await manager.findOne(Voucher, {
          where: { voucherId },
        });
        if (!oldVoucher) throw new NotFoundException('Voucher not found');
        if (
          oldVoucher.status === VoucherStatus.REPLACED ||
          oldVoucher.status === VoucherStatus.DEACTIVATED
        ) {
          throw new BadRequestException(
            'Voucher is already replaced or deactivated',
          );
        }

        const existingCodes = new Set(
          (await manager.find(Voucher, { select: ['code'] })).map((v) =>
            normalizeVoucherCode(v.code),
          ),
        );
        let newCode = generateRandomCode(8);
        while (existingCodes.has(normalizeVoucherCode(newCode))) {
          newCode = generateRandomCode(8);
        }

        let remaining = 0;
        if (oldVoucher.activatedByUserId) {
          const oldEntries = await manager.find(CreditLedgerEntry, {
            where: { voucherId: oldVoucher.voucherId },
          });
          remaining = Math.max(
            0,
            oldEntries.reduce((sum, e) => sum + e.amount, 0),
          );
        }

        const newVoucher = manager.create(Voucher, {
          code: newCode,
          batchId: oldVoucher.batchId,
          partnerId: oldVoucher.partnerId,
          sizeTier: oldVoucher.sizeTier,
          creditsTotal: oldVoucher.creditsTotal,
          status: oldVoucher.activatedByUserId
            ? VoucherStatus.ACTIVATED
            : VoucherStatus.ISSUED,
          activatedByUserId: oldVoucher.activatedByUserId,
          activatedAt: oldVoucher.activatedAt,
          expiresAt: oldVoucher.expiresAt,
          createdBy: adminId,
        });
        const savedNew = await manager.save(Voucher, newVoucher);

        oldVoucher.status = VoucherStatus.REPLACED;
        oldVoucher.replacedByVoucherId = savedNew.voucherId;
        oldVoucher.deactivatedReason = dto.reason.trim();
        oldVoucher.updatedBy = adminId;
        await manager.save(Voucher, oldVoucher);

        if (oldVoucher.activatedByUserId && remaining > 0) {
          await manager.save(
            CreditLedgerEntry,
            manager.create(CreditLedgerEntry, {
              voucherId: oldVoucher.voucherId,
              userId: oldVoucher.activatedByUserId,
              event: CreditLedgerEvent.ADMIN_ADJUSTED,
              amount: -remaining,
              reason: `Transferred to replacement voucher ${savedNew.code}: ${dto.reason.trim()}`,
              actorId: adminId,
            }),
          );
          await manager.save(
            CreditLedgerEntry,
            manager.create(CreditLedgerEntry, {
              voucherId: savedNew.voucherId,
              userId: oldVoucher.activatedByUserId,
              event: CreditLedgerEvent.ADMIN_ADJUSTED,
              amount: remaining,
              reason: `Replacement for voucher ${oldVoucher.code}: ${dto.reason.trim()}`,
              actorId: adminId,
            }),
          );
        }

        return { oldVoucher, replacement: savedNew };
      },
    );

    await this.auditTrail.record(
      'VOUCHER',
      voucherId,
      'REPLACE_VOUCHER',
      { voucherId },
      {
        replacedByVoucherId: replacement.voucherId,
        code: replacement.code,
        reason: dto.reason,
      },
      adminId,
    );

    const full = await this.voucherRepo.findOne({
      where: { voucherId: replacement.voucherId },
      relations: ['partner', 'batch', 'activatedBy'],
    });
    const entries = await this.ledgerRepo.find({
      where: { voucherId: replacement.voucherId },
    });
    return this.mapVoucherResponse(full!, entries);
  }

  async deactivateVoucher(
    voucherId: string,
    dto: AdminDeactivateVoucherDto,
    adminId: string,
  ): Promise<VoucherResponse> {
    if (!dto.reason?.trim()) {
      throw new BadRequestException(
        'A reason is required to deactivate a voucher',
      );
    }

    await this.dataSource.transaction(async (manager) => {
      const voucher = await manager.findOne(Voucher, { where: { voucherId } });
      if (!voucher) throw new NotFoundException('Voucher not found');

      if (voucher.activatedByUserId) {
        const entries = await manager.find(CreditLedgerEntry, {
          where: { voucherId },
        });
        const remaining = entries.reduce((sum, e) => sum + e.amount, 0);
        if (remaining > 0) {
          await manager.save(
            CreditLedgerEntry,
            manager.create(CreditLedgerEntry, {
              voucherId,
              userId: voucher.activatedByUserId,
              event: CreditLedgerEvent.ADMIN_ADJUSTED,
              amount: -remaining,
              reason: `Deactivated by admin: ${dto.reason.trim()}`,
              actorId: adminId,
            }),
          );
        }
      }

      voucher.status = VoucherStatus.DEACTIVATED;
      voucher.deactivatedReason = dto.reason.trim();
      voucher.updatedBy = adminId;
      await manager.save(Voucher, voucher);
    });

    await this.auditTrail.record(
      'VOUCHER',
      voucherId,
      'DEACTIVATE_VOUCHER',
      null,
      { status: VoucherStatus.DEACTIVATED, reason: dto.reason },
      adminId,
    );

    const full = await this.voucherRepo.findOne({
      where: { voucherId },
      relations: ['partner', 'batch', 'activatedBy'],
    });
    const entries = await this.ledgerRepo.find({ where: { voucherId } });
    return this.mapVoucherResponse(full!, entries);
  }

  async adjustCredits(
    voucherId: string,
    dto: AdminAdjustCreditsDto,
    adminId: string,
  ): Promise<VoucherResponse> {
    if (!dto.reason?.trim()) {
      throw new BadRequestException('A reason is required to adjust credits');
    }
    if (dto.amount === 0) {
      throw new BadRequestException('Adjustment amount must be non-zero');
    }

    await this.dataSource.transaction(async (manager) => {
      const voucher = await manager.findOne(Voucher, { where: { voucherId } });
      if (!voucher) throw new NotFoundException('Voucher not found');
      if (!voucher.activatedByUserId) {
        throw new BadRequestException(
          'Cannot adjust credits on an unactivated voucher',
        );
      }

      const entries = await manager.find(CreditLedgerEntry, {
        where: { voucherId },
      });
      const current = entries.reduce((sum, e) => sum + e.amount, 0);
      if (current + dto.amount < 0) {
        throw new BadRequestException(
          `Adjustment would reduce balance below 0 (current: ${current})`,
        );
      }

      await manager.save(
        CreditLedgerEntry,
        manager.create(CreditLedgerEntry, {
          voucherId,
          userId: voucher.activatedByUserId,
          event: CreditLedgerEvent.ADMIN_ADJUSTED,
          amount: dto.amount,
          reason: dto.reason.trim(),
          actorId: adminId,
        }),
      );
    });

    await this.auditTrail.record(
      'VOUCHER',
      voucherId,
      'ADJUST_CREDITS',
      null,
      { amount: dto.amount, reason: dto.reason },
      adminId,
    );

    const full = await this.voucherRepo.findOne({
      where: { voucherId },
      relations: ['partner', 'batch', 'activatedBy'],
    });
    const entries = await this.ledgerRepo.find({ where: { voucherId } });
    return this.mapVoucherResponse(full!, entries);
  }

  async extendExpiry(
    voucherId: string,
    dto: AdminExtendExpiryDto,
    adminId: string,
  ): Promise<VoucherResponse> {
    if (!dto.reason?.trim()) {
      throw new BadRequestException(
        'A reason is required to extend voucher expiry',
      );
    }

    const newExpiry = new Date(dto.expiresAt);
    if (Number.isNaN(newExpiry.getTime())) {
      throw new BadRequestException('Invalid expiresAt date');
    }

    const voucher = await this.voucherRepo.findOne({ where: { voucherId } });
    if (!voucher) throw new NotFoundException('Voucher not found');
    if (!voucher.activatedByUserId) {
      throw new BadRequestException('Voucher has not been activated yet');
    }

    const oldExpiry = voucher.expiresAt?.toISOString() ?? null;
    voucher.expiresAt = newExpiry;
    if (voucher.status === VoucherStatus.EXPIRED && newExpiry > new Date()) {
      voucher.status = VoucherStatus.ACTIVATED;
    }
    voucher.updatedBy = adminId;
    await this.voucherRepo.save(voucher);

    await this.auditTrail.record(
      'VOUCHER',
      voucherId,
      'EXTEND_EXPIRY',
      { expiresAt: oldExpiry },
      { expiresAt: newExpiry.toISOString(), reason: dto.reason },
      adminId,
    );

    const full = await this.voucherRepo.findOne({
      where: { voucherId },
      relations: ['partner', 'batch', 'activatedBy'],
    });
    const entries = await this.ledgerRepo.find({ where: { voucherId } });
    return this.mapVoucherResponse(full!, entries);
  }

  /* ---------------------------------------------------------------- */
  /*  Phase 2: Partner Usage Report (Consent-Gated)                    */
  /* ---------------------------------------------------------------- */

  async getPartnerUsageReport(
    partnerId: string,
    month?: string,
  ): Promise<PartnerUsageReportResponse> {
    const partner = await this.partnerRepo.findOne({ where: { partnerId } });
    if (!partner) throw new NotFoundException('Partner not found');

    const targetMonth =
      month && /^\d{4}-\d{2}$/.test(month)
        ? month
        : new Date().toISOString().slice(0, 7);
    const [yStr, mStr] = targetMonth.split('-');
    const periodStart = new Date(Date.UTC(Number(yStr), Number(mStr) - 1, 1));
    const periodEnd = new Date(Date.UTC(Number(yStr), Number(mStr), 1));
    const now = new Date();
    const settings = await this.getVoucherSettings();
    const expiryHorizon = new Date(
      now.getTime() + settings.expiryThresholdReportDays * 86400_000,
    );

    const vouchers = await this.voucherRepo.find({
      where: { partnerId },
      relations: ['activatedBy'],
      order: { createdOn: 'DESC' },
    });

    const voucherIds = vouchers.map((v) => v.voucherId);
    const entries =
      voucherIds.length > 0
        ? await this.ledgerRepo.find({ where: { voucherId: In(voucherIds) } })
        : [];
    const byVoucher = new Map<string, CreditLedgerEntry[]>();
    for (const e of entries) {
      const arr = byVoucher.get(e.voucherId) ?? [];
      arr.push(e);
      byVoucher.set(e.voucherId, arr);
    }

    let vouchersIssuedInMonth = 0;
    let vouchersActivatedInMonth = 0;
    let vouchersActivatedTotal = 0;
    let washesCompletedInMonth = 0;
    let washesCompletedTotal = 0;
    let creditsRemainingTotal = 0;

    const consentedCustomers: PartnerUsageConsentedCustomer[] = [];
    const expiringVouchers: PartnerExpiringVoucherRow[] = [];

    for (const v of vouchers) {
      if (v.createdOn >= periodStart && v.createdOn < periodEnd) {
        vouchersIssuedInMonth += 1;
      }
      if (v.activatedAt) {
        vouchersActivatedTotal += 1;
        if (v.activatedAt >= periodStart && v.activatedAt < periodEnd) {
          vouchersActivatedInMonth += 1;
        }
      }

      const vEntries = byVoucher.get(v.voucherId) ?? [];
      const mapped = this.mapVoucherResponse(v, vEntries);
      const usedEntries = vEntries.filter(
        (e) => e.event === CreditLedgerEvent.USED,
      );
      washesCompletedTotal += usedEntries.length;
      washesCompletedInMonth += usedEntries.filter(
        (e) => e.createdOn >= periodStart && e.createdOn < periodEnd,
      ).length;

      if (v.status === VoucherStatus.ACTIVATED) {
        creditsRemainingTotal += mapped.creditsRemaining;
      }

      const customer = v.activatedBy;
      const hasConsent = !!customer?.partnerConsent;
      const customerName = customer
        ? `${customer.firstName ?? ''} ${customer.lastName ?? ''}`.trim() ||
          customer.displayName
        : '';

      if (v.activatedAt && customer && hasConsent) {
        consentedCustomers.push({
          userId: customer.userId,
          customerName,
          voucherCode: v.code,
          sizeTier: v.sizeTier,
          activatedAt: v.activatedAt.toISOString(),
          expiresAt: v.expiresAt?.toISOString() ?? null,
          washesCompleted: usedEntries.length,
          creditsRemaining: mapped.creditsRemaining,
          consentAt: customer.partnerConsentAt?.toISOString() ?? null,
        });
      }

      if (
        v.status === VoucherStatus.ACTIVATED &&
        v.expiresAt &&
        v.expiresAt > now &&
        v.expiresAt <= expiryHorizon &&
        mapped.creditsRemaining > 0
      ) {
        const daysUntilExpiry = Math.ceil(
          (v.expiresAt.getTime() - now.getTime()) / 86400_000,
        );
        expiringVouchers.push({
          voucherId: v.voucherId,
          code: v.code,
          sizeTier: v.sizeTier,
          creditsRemaining: mapped.creditsRemaining,
          expiresAt: v.expiresAt.toISOString(),
          daysUntilExpiry,
          // Strictly mask customer name unless consented
          customerName: hasConsent ? customerName : null,
          hasPartnerConsent: hasConsent,
        });
      }
    }

    return {
      partner: this.toPartnerResponse(partner),
      month: targetMonth,
      summary: {
        vouchersIssuedInMonth,
        vouchersIssuedTotal: vouchers.length,
        vouchersActivatedInMonth,
        vouchersActivatedTotal,
        washesCompletedInMonth,
        washesCompletedTotal,
        creditsRemainingTotal,
        vouchersCloseToExpiry: expiringVouchers.length,
        consentedCustomersCount: consentedCustomers.length,
      },
      consentedCustomers,
      expiringVouchers,
    };
  }

  async exportPartnerUsageExcel(
    partnerId: string,
    month?: string,
  ): Promise<{ filename: string; buffer: Buffer }> {
    const report = await this.getPartnerUsageReport(partnerId, month);
    const wb = new ExcelJS.Workbook();
    wb.creator = 'NEXA Auto Care';

    const summarySheet = wb.addWorksheet('Summary');
    summarySheet.addRow(['NEXA Care Partner Usage Report']);
    summarySheet.addRow(['Partner', report.partner.name]);
    summarySheet.addRow(['Month', report.month]);
    summarySheet.addRow([]);
    summarySheet.addRow(['Metric', 'Value']);
    summarySheet.addRow([
      'Vouchers Issued (Month)',
      report.summary.vouchersIssuedInMonth,
    ]);
    summarySheet.addRow([
      'Vouchers Issued (Total)',
      report.summary.vouchersIssuedTotal,
    ]);
    summarySheet.addRow([
      'Vouchers Activated (Month)',
      report.summary.vouchersActivatedInMonth,
    ]);
    summarySheet.addRow([
      'Vouchers Activated (Total)',
      report.summary.vouchersActivatedTotal,
    ]);
    summarySheet.addRow([
      'Washes Completed (Month)',
      report.summary.washesCompletedInMonth,
    ]);
    summarySheet.addRow([
      'Washes Completed (Total)',
      report.summary.washesCompletedTotal,
    ]);
    summarySheet.addRow([
      'Credits Remaining',
      report.summary.creditsRemainingTotal,
    ]);
    summarySheet.addRow([
      'Vouchers Close to Expiry',
      report.summary.vouchersCloseToExpiry,
    ]);

    const custSheet = wb.addWorksheet('Consented Customers');
    custSheet.addRow([
      'Customer Name',
      'Voucher Code',
      'Size Tier',
      'Activated At',
      'Expires At',
      'Washes Completed',
      'Credits Remaining',
    ]);
    for (const c of report.consentedCustomers) {
      custSheet.addRow([
        c.customerName,
        c.voucherCode,
        TIER_LABELS[c.sizeTier] ?? c.sizeTier,
        c.activatedAt,
        c.expiresAt ?? '',
        c.washesCompleted,
        c.creditsRemaining,
      ]);
    }

    const expSheet = wb.addWorksheet('Expiring Vouchers');
    expSheet.addRow([
      'Voucher Code',
      'Size Tier',
      'Credits Remaining',
      'Expires At',
      'Days Left',
      'Customer (If Consented)',
    ]);
    for (const e of report.expiringVouchers) {
      expSheet.addRow([
        e.code,
        TIER_LABELS[e.sizeTier] ?? e.sizeTier,
        e.creditsRemaining,
        e.expiresAt,
        e.daysUntilExpiry,
        e.customerName ?? 'Consent Not Given',
      ]);
    }

    const arrayBuf = await wb.xlsx.writeBuffer();
    const safeName = report.partner.name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-');
    return {
      filename: `partner-usage-${safeName}-${report.month}.xlsx`,
      buffer: Buffer.from(arrayBuf),
    };
  }

  /* ---------------------------------------------------------------- */
  /*  Mapper                                                           */
  /* ---------------------------------------------------------------- */

  mapVoucherResponse(
    v: Voucher,
    entries: CreditLedgerEntry[],
  ): VoucherResponse {
    const creditsRemaining = Math.max(
      0,
      entries.reduce((sum, e) => sum + e.amount, 0),
    );

    // Track bookings with RESERVED without USED or RELEASED
    const bookingState = new Map<string, Set<CreditLedgerEvent>>();
    let creditsUsed = 0;
    for (const e of entries) {
      if (e.event === CreditLedgerEvent.USED) {
        creditsUsed += 1;
      }
      if (e.bookingId) {
        const set =
          bookingState.get(e.bookingId) ?? new Set<CreditLedgerEvent>();
        set.add(e.event);
        bookingState.set(e.bookingId, set);
      }
    }
    let creditsReserved = 0;
    for (const set of bookingState.values()) {
      if (
        set.has(CreditLedgerEvent.RESERVED) &&
        !set.has(CreditLedgerEvent.USED) &&
        !set.has(CreditLedgerEvent.RELEASED)
      ) {
        creditsReserved += 1;
      }
    }

    const cust = v.activatedBy;
    const activatedByName = cust
      ? `${cust.firstName ?? ''} ${cust.lastName ?? ''}`.trim() ||
        cust.displayName
      : null;

    return {
      voucherId: v.voucherId,
      code: v.code,
      batchId: v.batchId,
      batchCode: v.batch?.batchCode,
      partnerId: v.partnerId,
      partnerName: v.partner?.name,
      sizeTier: v.sizeTier,
      creditsTotal: v.creditsTotal,
      creditsRemaining,
      creditsReserved,
      creditsUsed,
      status: v.status,
      activatedByUserId: v.activatedByUserId,
      activatedByName,
      activatedByEmail: cust?.email ?? null,
      activatedAt: v.activatedAt?.toISOString() ?? null,
      expiresAt: v.expiresAt?.toISOString() ?? null,
      replacedByVoucherId: v.replacedByVoucherId,
      deactivatedReason: v.deactivatedReason,
      createdAt: v.createdOn.toISOString(),
    };
  }
}
