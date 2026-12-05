BEGIN;

ALTER TABLE receipt_uploads
  ADD COLUMN parse_result jsonb,
  ADD COLUMN parse_error text,
  ADD COLUMN parse_attempts integer NOT NULL DEFAULT 0,
  ADD COLUMN parse_available_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN lease_token uuid,
  ADD COLUMN lease_expires_at timestamptz;

CREATE INDEX receipt_uploads_expired_lease_idx
  ON receipt_uploads (lease_expires_at) WHERE status = 'processing';

COMMIT;
