import { GetObjectCommand } from '@aws-sdk/client-s3';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { DataSource } from 'typeorm';
import { createReceiptStorage } from './receipt-storage';

class InferenceAuthorizationError extends Error {
  constructor() {
    super(
      'Set RECEIPT_INFERENCE_API_KEY to the key configured in local-inference.',
    );
  }
}

const maxAttempts = 8;
const maxUpload = 8 * 1024 * 1024;
const schema = {
  tickets: ['supermarket', 'address', 'date', 'payment_method', 'total_amount'],
  items: ['name', 'quantity', 'price', 'total'],
  adjustments: ['name', 'total'],
};

type Job = {
  id: string;
  bucket: string;
  object_key: string;
  content_type: string;
  parse_attempts: number;
};

function validateResult(result: unknown) {
  if (!result || typeof result !== 'object') {
    throw new Error('Inference response is not an object.');
  }
  const groups = result as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(schema).map(([name, keys]) => {
      const rows = groups[name];
      if (!Array.isArray(rows) || (name === 'tickets' && rows.length !== 1)) {
        throw new Error('Inference response has invalid receipt arrays.');
      }
      return [
        name,
        rows.map((row: unknown) => {
          if (!row || typeof row !== 'object') {
            throw new Error('Inference response has an invalid receipt row.');
          }
          return Object.fromEntries(
            keys.map((key) => {
              const value = (row as Record<string, unknown>)[key];
              if (value !== null && typeof value !== 'string') {
                throw new Error(
                  'Inference response has an invalid receipt field.',
                );
              }
              return [key, value];
            }),
          );
        }),
      ];
    }),
  );
}

async function claim(database: DataSource, token: string) {
  await database.query(
    `UPDATE receipt_uploads
     SET status = 'failed', lease_token = NULL, lease_expires_at = NULL,
       parse_error = 'Parser interrupted on the final attempt.', updated_at = now()
     WHERE status = 'processing' AND lease_expires_at <= now()
       AND parse_attempts >= $1`,
    [maxAttempts],
  );

  const [job] = await database.query<Job[]>(
    `WITH candidate AS (
       SELECT id FROM receipt_uploads
       WHERE parse_attempts < $2 AND (
         (status = 'awaiting_parser' AND parse_available_at <= now())
         OR (status = 'processing' AND lease_expires_at <= now())
       )
       ORDER BY created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
     ), claimed AS (
       UPDATE receipt_uploads AS uploads
       SET status = 'processing', parse_attempts = parse_attempts + 1,
         lease_token = $1, lease_expires_at = now() + interval '70 minutes',
         updated_at = now()
       FROM candidate WHERE uploads.id = candidate.id
       RETURNING uploads.id, bucket, object_key, content_type, parse_attempts
     )
     SELECT * FROM claimed`,
    [token, maxAttempts],
  );
  return job;
}

async function extract(
  job: Job,
  storage: ReturnType<typeof createReceiptStorage>,
  endpoint: URL,
  apiKey: string,
) {
  const object = await storage.send(
    new GetObjectCommand({ Bucket: job.bucket, Key: job.object_key }),
    { abortSignal: AbortSignal.timeout(60_000) },
  );
  if (!object.Body) {
    throw new Error('The stored receipt is missing its body.');
  }
  const chunks: Buffer[] = [];
  let length = 0;
  const stream = object.Body.transformToWebStream();
  for await (const chunk of stream) {
    length += chunk.byteLength;
    if (length > maxUpload)
      throw new Error('The stored receipt exceeds 8 MiB.');
    chunks.push(Buffer.from(chunk));
  }
  if (!length) throw new Error('The stored receipt is empty.');

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': job.content_type,
      Authorization: 'Bearer ' + apiKey,
    },
    body: new Uint8Array(Buffer.concat(chunks, length)),
    redirect: 'error',
    signal: AbortSignal.timeout(3_700_000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 401 || response.status === 403) {
      throw new InferenceAuthorizationError();
    }
    const error = new Error(`Inference returned HTTP ${response.status}.`);
    if ([400, 413, 415, 422].includes(response.status)) {
      return { error: error.message, terminal: true } as const;
    }
    throw error;
  }
  return { result: validateResult(await response.json()) } as const;
}

async function processOne(
  database: DataSource,
  storage: ReturnType<typeof createReceiptStorage>,
  endpoint: URL,
  apiKey: string,
) {
  const token = randomUUID();
  const job = await claim(database, token);
  if (!job) return false;

  let outcome:
    | Awaited<ReturnType<typeof extract>>
    | { error: string; terminal: boolean };
  try {
    outcome = await extract(job, storage, endpoint, apiKey);
  } catch (error) {
    if (error instanceof InferenceAuthorizationError) {
      await database.query(
        `UPDATE receipt_uploads
         SET status = 'awaiting_parser', parse_attempts = parse_attempts - 1,
           lease_token = NULL, lease_expires_at = NULL, updated_at = now()
         WHERE id = $1 AND lease_token = $2 AND status = 'processing'`,
        [job.id, token],
      );
      throw error;
    }
    outcome = {
      error: 'Receipt processing could not complete.',
      terminal: false,
    };
  }

  if ('result' in outcome) {
    await database.query(
      `UPDATE receipt_uploads
       SET status = 'saved', parse_result = $3::jsonb, parse_error = NULL,
         lease_token = NULL, lease_expires_at = NULL, updated_at = now()
       WHERE id = $1 AND lease_token = $2 AND status = 'processing'`,
      [job.id, token, JSON.stringify(outcome.result)],
    );
    return true;
  }

  const failed = outcome.terminal || job.parse_attempts >= maxAttempts;
  await database.query(
    `UPDATE receipt_uploads
     SET status = $3, parse_error = $4, lease_token = NULL, lease_expires_at = NULL,
       parse_available_at = now() + make_interval(secs => $5), updated_at = now()
     WHERE id = $1 AND lease_token = $2 AND status = 'processing'`,
    [
      job.id,
      token,
      failed ? 'failed' : 'awaiting_parser',
      outcome.error,
      Math.min(15 * 2 ** (job.parse_attempts - 1), 300),
    ],
  );
  return true;
}

async function main() {
  for (const path of ['.env.local', '.env']) {
    if (existsSync(path)) process.loadEnvFile(path);
  }

  const apiKey = process.env.RECEIPT_INFERENCE_API_KEY;
  if (!apiKey || !/^[A-Za-z0-9_-]{32,}$/.test(apiKey)) {
    throw new InferenceAuthorizationError();
  }
  const connection = process.env.RECEIPT_WORKER_DATABASE_URL;
  if (!connection) throw new Error('Set RECEIPT_WORKER_DATABASE_URL.');
  const origin = new URL(
    process.env.RECEIPT_INFERENCE_URL || 'http://127.0.0.1:8765',
  );
  if (
    !['http:', 'https:'].includes(origin.protocol) ||
    !['127.0.0.1', 'localhost'].includes(origin.hostname) ||
    origin.username ||
    origin.password ||
    origin.pathname !== '/' ||
    origin.search ||
    origin.hash
  ) {
    throw new Error('Set RECEIPT_INFERENCE_URL to a loopback HTTP origin.');
  }

  const endpoint = new URL('/v1/receipts/extract', origin);
  const storage = createReceiptStorage();
  const database = new DataSource({ type: 'postgres', url: connection });
  await database.initialize();
  try {
    let stopping = false;
    const stop = () => {
      stopping = true;
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    console.info('Receipt inference worker ready.');
    while (!stopping) {
      try {
        const processed = await processOne(database, storage, endpoint, apiKey);
        if (!processed) await delay(5000);
      } catch (error) {
        if (error instanceof InferenceAuthorizationError) throw error;
        console.error(
          'The receipt queue could not be updated. Retrying in 15 seconds.',
        );
        await delay(15000);
      }
    }
  } finally {
    storage.destroy();
    await database.destroy();
  }
}

void main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : '';
  if (
    message.startsWith('Set RECEIPT_') ||
    message === 'Receipt object storage is not configured.'
  ) {
    console.error(message);
  } else {
    console.error(
      'The receipt worker could not start. Check its database and storage configuration.',
    );
  }
  process.exitCode = 1;
});
