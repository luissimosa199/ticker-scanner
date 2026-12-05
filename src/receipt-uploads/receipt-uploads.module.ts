import { Module } from '@nestjs/common';
import {
  ReceiptUploadGuard,
  ReceiptUploadsController,
} from './receipt-uploads.controller';
import { ReceiptUploadsService } from './receipt-uploads.service';

@Module({
  controllers: [ReceiptUploadsController],
  providers: [ReceiptUploadGuard, ReceiptUploadsService],
})
export class ReceiptUploadsModule {}
