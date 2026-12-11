import {
  BadRequestException,
  ConflictException,
  Controller,
  Get,
  Headers,
  NotFoundException,
  Param,
  Post,
  ServiceUnavailableException,
  UnauthorizedException,
  UploadedFile,
  UseGuards,
  UseInterceptors,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { createHash, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ReceiptUploadsService } from './receipt-uploads.service';

const uploadLimit = 8 * 1024 * 1024;
const receiptId =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

@Injectable()
export class ReceiptUploadGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const key = process.env.RECEIPT_UPLOAD_KEY;
    if (!key || Buffer.byteLength(key) < 32) {
      throw new ServiceUnavailableException('Receipt uploads are disabled.');
    }

    const { authorization } = context
      .switchToHttp()
      .getRequest<{ headers: { authorization?: string } }>().headers;
    const hash = (value: string) => createHash('sha256').update(value).digest();
    if (
      !authorization ||
      !timingSafeEqual(hash(authorization), hash('Bearer ' + key))
    ) {
      throw new UnauthorizedException('Invalid receipt upload key.');
    }
    return true;
  }
}

@UseGuards(ReceiptUploadGuard)
@Controller('receipt-uploads')
export class ReceiptUploadsController {
  constructor(private readonly receipts: ReceiptUploadsService) {}

  @Post()
  @UseInterceptors(
    FileInterceptor('photo', { limits: { fileSize: uploadLimit } }),
  )
  async upload(
    @Headers('idempotency-key') id: string | undefined,
    @UploadedFile() file: { buffer: Buffer } | undefined,
  ) {
    if (!id || !receiptId.test(id)) {
      throw new BadRequestException('A valid upload ID is required.');
    }
    if (!file?.buffer?.length) {
      throw new BadRequestException('A receipt photo is required.');
    }

    const job = await this.receipts.upload(id.toLowerCase(), file.buffer);
    if (!job) {
      throw new ConflictException(
        'This upload ID already belongs to another photo.',
      );
    }
    return job;
  }

  @Get(':id')
  async status(@Param('id') id: string) {
    const job =
      receiptId.test(id) && (await this.receipts.status(id.toLowerCase()));
    if (!job) {
      throw new NotFoundException('Receipt upload not found.');
    }
    return job;
  }

  @Post(':id/save')
  async save(@Param('id') id: string) {
    if (!receiptId.test(id)) {
      throw new NotFoundException('Receipt upload not found.');
    }
    const email = process.env.DEMO_USER_EMAIL;
    if (!email) {
      throw new ServiceUnavailableException('DEMO_USER_EMAIL is not set.');
    }
    return this.receipts.saveToTickets(id.toLowerCase(), email);
  }
}
