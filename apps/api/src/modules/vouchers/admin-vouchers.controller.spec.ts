import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import type { Response } from 'express';
import { AdminVouchersController } from './admin-vouchers.controller';
import { VouchersService } from './vouchers.service';

describe('AdminVouchersController', () => {
  const createController = async (
    configValues: Record<string, string | undefined>,
  ) => {
    const mockVouchersService = {
      generateBatchCsv: jest.fn().mockResolvedValue({
        filename: 'BATCH-vouchers.csv',
        csv: 'code\nABCD-1234',
      }),
      generateBatchPdfBuffer: jest.fn().mockResolvedValue({
        filename: 'BATCH-qr-vouchers.pdf',
        buffer: Buffer.from('%PDF-1.4'),
      }),
    };

    const mockConfigService = {
      get: jest.fn((key: string) => configValues[key]),
    };

    const module: TestingModule = await Test.createTestingModule({
      controllers: [AdminVouchersController],
      providers: [
        { provide: VouchersService, useValue: mockVouchersService },
        { provide: ConfigService, useValue: mockConfigService },
      ],
    }).compile();

    return {
      controller: module.get<AdminVouchersController>(AdminVouchersController),
      vouchersService: mockVouchersService,
    };
  };

  const makeMockRes = () =>
    ({
      setHeader: jest.fn(),
      send: jest.fn(),
    }) as unknown as Response;

  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it('uses app.frontendUrl when configured', async () => {
    const { controller, vouchersService } = await createController({
      'app.frontendUrl': 'https://nexaautocare.com/',
    });
    const res = makeMockRes();

    await controller.downloadBatchPdf('batch-1', res);

    expect(vouchersService.generateBatchPdfBuffer).toHaveBeenCalledWith(
      'batch-1',
      'https://nexaautocare.com',
    );
  });

  it('falls back to app.webOrigin when FRONTEND_URL is not set', async () => {
    delete process.env.FRONTEND_URL;
    const { controller, vouchersService } = await createController({
      'app.webOrigin': 'https://nexaautocare.com,http://localhost:5173',
    });
    const res = makeMockRes();

    await controller.downloadBatchCsv('batch-1', res);

    expect(vouchersService.generateBatchCsv).toHaveBeenCalledWith(
      'batch-1',
      'https://nexaautocare.com',
    );
  });

  it('defaults to https://nexaautocare.com (never .co.uk) when no env URL is set', async () => {
    delete process.env.FRONTEND_URL;
    delete process.env.WEB_ORIGIN;
    const { controller, vouchersService } = await createController({});
    const res = makeMockRes();

    await controller.downloadBatchPdf('batch-1', res);

    expect(vouchersService.generateBatchPdfBuffer).toHaveBeenCalledWith(
      'batch-1',
      'https://nexaautocare.com',
    );
  });

  it('ignores non-HTTP origins such as * and invalid FRONTEND_URL values', async () => {
    delete process.env.FRONTEND_URL;
    delete process.env.WEB_ORIGIN;
    const { controller, vouchersService } = await createController({
      FRONTEND_URL: 'not-a-url',
      'app.webOrigin': '*',
    });
    const res = makeMockRes();

    await controller.downloadBatchPdf('batch-1', res);

    expect(vouchersService.generateBatchPdfBuffer).toHaveBeenCalledWith(
      'batch-1',
      'https://nexaautocare.com',
    );
  });
});
