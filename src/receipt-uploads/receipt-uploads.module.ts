import { Module } from '@nestjs/common';
import { ReceiptUploadsController } from './receipt-uploads.controller';
import { ReceiptUploadsService } from './receipt-uploads.service';

@Module({
  controllers: [ReceiptUploadsController],
  providers: [ReceiptUploadsService],
})
export class ReceiptUploadsModule {}
