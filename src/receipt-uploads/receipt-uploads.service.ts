import { PutObjectCommand } from '@aws-sdk/client-s3';
import {
  BadRequestException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { createHash } from 'node:crypto';
import { DataSource } from 'typeorm';
import { createReceiptStorage } from './receipt-storage';

type ReceiptStatus = {
  id: string;
  status: string;
};

function imageType(body: Buffer) {
  if (body.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) {
    return { extension: 'jpg', contentType: 'image/jpeg' };
  }
  if (body.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
    return { extension: 'png', contentType: 'image/png' };
  }
  if (
    body.toString('ascii', 0, 4) === 'RIFF' &&
    body.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return { extension: 'webp', contentType: 'image/webp' };
  }
  throw new BadRequestException('Use a JPEG, PNG, or WebP photo.');
}

@Injectable()
export class ReceiptUploadsService {
  constructor(@InjectDataSource() private readonly database: DataSource) {}

  async upload(id: string, body: Buffer): Promise<ReceiptStatus | null> {
    const { extension, contentType } = imageType(body);
    const checksum = createHash('sha256').update(body).digest('hex');
    const objectKey = 'receipts/' + id + '.' + extension;
    const bucket = process.env.RECEIPT_BUCKET || 'uploads';

    await this.database.query(
      `INSERT INTO receipt_uploads (id, bucket, object_key, content_type, checksum)
        VALUES ($1, $2, $3, $4, $5) ON CONFLICT (id) DO NOTHING`,
      [id, bucket, objectKey, contentType, checksum],
    );
    const [job] = await this.database.query<
      (ReceiptStatus & {
        checksum: string;
        bucket: string;
        object_key: string;
      })[]
    >(
      'SELECT id, status, checksum, bucket, object_key FROM receipt_uploads WHERE id = $1',
      [id],
    );
    if (job.checksum !== checksum) {
      return null;
    }
    if (job.status !== 'uploading') {
      return { id: job.id, status: job.status };
    }

    try {
      const client = createReceiptStorage();
      try {
        await client.send(
          new PutObjectCommand({
            Bucket: job.bucket,
            Key: job.object_key,
            Body: body,
            ContentType: contentType,
          }),
        );
      } finally {
        client.destroy();
      }
    } catch {
      throw new ServiceUnavailableException(
        'Photo storage is temporarily unavailable. Retry the same upload.',
      );
    }

    await this.database.query(
      `UPDATE receipt_uploads SET status = 'awaiting_parser', updated_at = now()
        WHERE id = $1 AND status = 'uploading'`,
      [id],
    );
    return this.status(id);
  }

  async status(id: string): Promise<ReceiptStatus | null> {
    const [job] = await this.database.query<ReceiptStatus[]>(
      'SELECT id, status FROM receipt_uploads WHERE id = $1',
      [id],
    );
    return job ?? null;
  }
}
