BEGIN;

CREATE TABLE receipt_uploads (
  id uuid PRIMARY KEY,
  bucket text NOT NULL,
  object_key text NOT NULL,
  content_type text NOT NULL,
  checksum text NOT NULL,
  status text NOT NULL DEFAULT 'uploading'
    CHECK (status IN ('uploading', 'awaiting_parser', 'processing', 'saved', 'failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (bucket, object_key)
);

CREATE INDEX receipt_uploads_awaiting_parser_idx
  ON receipt_uploads (created_at, id) WHERE status = 'awaiting_parser';

COMMIT;
