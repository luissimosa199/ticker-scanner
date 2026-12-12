ALTER TABLE receipt_uploads ADD COLUMN IF NOT EXISTS user_email character varying;
CREATE INDEX IF NOT EXISTS receipt_uploads_user_email_created_at_idx ON receipt_uploads (user_email, created_at DESC);
