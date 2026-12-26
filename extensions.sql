CREATE TABLE IF NOT EXISTS product_images (
  image_key text PRIMARY KEY, mime text NOT NULL, bytes bytea NOT NULL,
  uploaded_by bigint REFERENCES users(id) ON DELETE SET NULL, created_at bigint NOT NULL
);
CREATE INDEX IF NOT EXISTS products_image ON products(image, archived);
CREATE TABLE IF NOT EXISTS authenticators (
  user_id bigint PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  sealed text NOT NULL, enabled integer NOT NULL DEFAULT 0, expires_at bigint NOT NULL,
  last_step bigint NOT NULL DEFAULT -1, setup_session text
);
CREATE TABLE IF NOT EXISTS recovery_codes (
  user_id bigint NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash text NOT NULL, PRIMARY KEY(user_id, code_hash)
);
CREATE TABLE IF NOT EXISTS password_resets (
  token_hash text PRIMARY KEY, user_id bigint NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  expires_at bigint NOT NULL
);
