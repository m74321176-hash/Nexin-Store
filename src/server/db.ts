import pg from 'pg';
import type {Pool as PgPool, PoolClient} from 'pg';

const {Pool} = pg;

export class DatabaseNotConfiguredError extends Error {
  constructor() {
    super('DATABASE_URL is not configured');
    this.name = 'DatabaseNotConfiguredError';
  }
}

let pool: PgPool | null = null;
let schemaReadyPromise: Promise<void> | null = null;

function createPool(): PgPool {
  const connectionString = process.env.DATABASE_URL?.trim();
  if (!connectionString) {
    throw new DatabaseNotConfiguredError();
  }

  const isLocal =
    connectionString.includes('localhost') ||
    connectionString.includes('127.0.0.1') ||
    connectionString.includes('/cloudsql/');

  const rejectUnauthorized =
    String(process.env.DB_SSL_REJECT_UNAUTHORIZED ?? '')
      .trim()
      .toLowerCase() !== 'false';
  const sslCa = process.env.DB_SSL_CA?.trim() || undefined;

  const nextPool = new Pool({
    connectionString,
    ssl: isLocal
      ? false
      : {
          rejectUnauthorized,
          ...(sslCa ? {ca: sslCa} : {}),
        },
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });

  nextPool.on('error', (err) => {
    console.warn('PostgreSQL pool error:', err);
  });

  return nextPool;
}

async function runSchemaMigrations(targetPool: PgPool): Promise<void> {
  await targetPool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      username TEXT NOT NULL,
      username_lower TEXT NOT NULL UNIQUE,
      email TEXT NOT NULL UNIQUE,
      phone TEXT NOT NULL DEFAULT '',
      password_hash TEXT NOT NULL,
      balance_syp NUMERIC(24, 10) NOT NULL DEFAULT 0,
      is_banned BOOLEAN NOT NULL DEFAULT FALSE,
      banned_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE users
      ADD COLUMN IF NOT EXISTS phone TEXT NOT NULL DEFAULT '';

    ALTER TABLE users
      ADD COLUMN IF NOT EXISTS is_banned BOOLEAN NOT NULL DEFAULT FALSE;

    ALTER TABLE users
      ADD COLUMN IF NOT EXISTS banned_at TIMESTAMPTZ;

    ALTER TABLE users
      ADD COLUMN IF NOT EXISTS google_sub TEXT;

    ALTER TABLE users
      ADD COLUMN IF NOT EXISTS google_email TEXT;

    ALTER TABLE users
      ADD COLUMN IF NOT EXISTS google_linked_at TIMESTAMPTZ;

    ALTER TABLE users
      ADD COLUMN IF NOT EXISTS password_enabled BOOLEAN NOT NULL DEFAULT TRUE;

    ALTER TABLE users
      ADD COLUMN IF NOT EXISTS username_required BOOLEAN NOT NULL DEFAULT FALSE;

    CREATE UNIQUE INDEX IF NOT EXISTS idx_users_google_sub_unique
      ON users(google_sub) WHERE google_sub IS NOT NULL;

    CREATE TABLE IF NOT EXISTS email_verification_codes (
      id SERIAL PRIMARY KEY,
      email TEXT NOT NULL,
      username TEXT NOT NULL,
      username_lower TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      expires_at TIMESTAMPTZ NOT NULL,
      used_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE email_verification_codes
      ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0;

    ALTER TABLE email_verification_codes
      ADD COLUMN IF NOT EXISTS used_at TIMESTAMPTZ;

    ALTER TABLE email_verification_codes
      ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

    CREATE INDEX IF NOT EXISTS idx_email_verification_email
      ON email_verification_codes(email, created_at DESC);

    CREATE TABLE IF NOT EXISTS refresh_tokens (
      id SERIAL PRIMARY KEY,
      token_hash TEXT NOT NULL UNIQUE,
      encrypted_token TEXT NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      family_id TEXT NOT NULL,
      replaced_by_hash TEXT,
      revoked_at TIMESTAMPTZ,
      expires_at TIMESTAMPTZ NOT NULL,
      last_used_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE refresh_tokens
      ADD COLUMN IF NOT EXISTS encrypted_token TEXT NOT NULL DEFAULT '';

    ALTER TABLE refresh_tokens
      ADD COLUMN IF NOT EXISTS family_id TEXT NOT NULL DEFAULT '';

    ALTER TABLE refresh_tokens
      ADD COLUMN IF NOT EXISTS replaced_by_hash TEXT;

    ALTER TABLE refresh_tokens
      ADD COLUMN IF NOT EXISTS revoked_at TIMESTAMPTZ;

    ALTER TABLE refresh_tokens
      ADD COLUMN IF NOT EXISTS last_used_at TIMESTAMPTZ;

    ALTER TABLE refresh_tokens
      ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

    CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user_id
      ON refresh_tokens(user_id, expires_at DESC);

    CREATE INDEX IF NOT EXISTS idx_refresh_tokens_family_id
      ON refresh_tokens(family_id);

    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      encrypted_token TEXT NOT NULL DEFAULT '',
      refresh_token_id INTEGER REFERENCES refresh_tokens(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE sessions
      ADD COLUMN IF NOT EXISTS encrypted_token TEXT NOT NULL DEFAULT '';

    ALTER TABLE sessions
      ADD COLUMN IF NOT EXISTS refresh_token_id INTEGER REFERENCES refresh_tokens(id) ON DELETE CASCADE;

    ALTER TABLE sessions
      ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

    CREATE INDEX IF NOT EXISTS idx_sessions_user_id ON sessions(user_id);
    CREATE INDEX IF NOT EXISTS idx_sessions_refresh_token_id ON sessions(refresh_token_id);

    CREATE TABLE IF NOT EXISTS password_reset_tokens (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      expires_at TIMESTAMPTZ NOT NULL,
      used_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE password_reset_tokens
      ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0;

    ALTER TABLE password_reset_tokens
      ADD COLUMN IF NOT EXISTS used_at TIMESTAMPTZ;

    ALTER TABLE password_reset_tokens
      ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

    CREATE INDEX IF NOT EXISTS idx_password_reset_user_token
      ON password_reset_tokens(user_id, token_hash);

    CREATE TABLE IF NOT EXISTS password_change_tokens (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      expires_at TIMESTAMPTZ NOT NULL,
      used_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE password_change_tokens
      ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0;

    ALTER TABLE password_change_tokens
      ADD COLUMN IF NOT EXISTS used_at TIMESTAMPTZ;

    ALTER TABLE password_change_tokens
      ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

    CREATE INDEX IF NOT EXISTS idx_password_change_user_token
      ON password_change_tokens(user_id, token_hash);

    CREATE TABLE IF NOT EXISTS account_deletion_tokens (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      expires_at TIMESTAMPTZ NOT NULL,
      used_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE account_deletion_tokens
      ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0;

    ALTER TABLE account_deletion_tokens
      ADD COLUMN IF NOT EXISTS used_at TIMESTAMPTZ;

    ALTER TABLE account_deletion_tokens
      ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

    CREATE INDEX IF NOT EXISTS idx_account_deletion_user_token
      ON account_deletion_tokens(user_id, token_hash);

    CREATE TABLE IF NOT EXISTS transactions (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      amount_syp NUMERIC(24, 10) NOT NULL,
      type TEXT NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE transactions
      ADD COLUMN IF NOT EXISTS note TEXT NOT NULL DEFAULT '';

    ALTER TABLE transactions
      ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

    CREATE INDEX IF NOT EXISTS idx_transactions_user_created
      ON transactions(user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS orders (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      order_number TEXT NOT NULL DEFAULT '',
      ns_order_number TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      service_name TEXT NOT NULL DEFAULT '',
      package_name TEXT NOT NULL DEFAULT '',
      product_id BIGINT,
      section_id TEXT NOT NULL DEFAULT '',
      qty INTEGER NOT NULL DEFAULT 1,
      amount_syp NUMERIC(24, 10) NOT NULL,
      supplier_total_syp NUMERIC(24, 10) NOT NULL DEFAULT 0,
      profit_syp NUMERIC(24, 10) NOT NULL DEFAULT 0,
      profit_percent NUMERIC(10, 4) NOT NULL DEFAULT 0,
      profit_mode TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'processing',
      dynamic_fields JSONB NOT NULL DEFAULT '{}'::jsonb,
      digital_code TEXT,
      refunded BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE orders
      ADD COLUMN IF NOT EXISTS order_number TEXT NOT NULL DEFAULT '';

    ALTER TABLE orders
      ADD COLUMN IF NOT EXISTS ns_order_number TEXT NOT NULL DEFAULT '';

    ALTER TABLE orders
      ADD COLUMN IF NOT EXISTS service_name TEXT NOT NULL DEFAULT '';

    ALTER TABLE orders
      ADD COLUMN IF NOT EXISTS package_name TEXT NOT NULL DEFAULT '';

    ALTER TABLE orders
      ADD COLUMN IF NOT EXISTS product_id BIGINT;

    ALTER TABLE orders
      ADD COLUMN IF NOT EXISTS section_id TEXT NOT NULL DEFAULT '';

    ALTER TABLE orders
      ADD COLUMN IF NOT EXISTS qty INTEGER NOT NULL DEFAULT 1;

    ALTER TABLE orders
      ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'processing';

    ALTER TABLE orders
      ADD COLUMN IF NOT EXISTS dynamic_fields JSONB NOT NULL DEFAULT '{}'::jsonb;

    ALTER TABLE orders
      ADD COLUMN IF NOT EXISTS digital_code TEXT;

    ALTER TABLE orders
      ADD COLUMN IF NOT EXISTS refunded BOOLEAN NOT NULL DEFAULT FALSE;

    ALTER TABLE orders
      ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

    ALTER TABLE orders
      ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

    ALTER TABLE orders
      ADD COLUMN IF NOT EXISTS supplier_total_syp NUMERIC(24, 10) NOT NULL DEFAULT 0;

    ALTER TABLE orders
      ADD COLUMN IF NOT EXISTS profit_syp NUMERIC(24, 10) NOT NULL DEFAULT 0;

    ALTER TABLE orders
      ADD COLUMN IF NOT EXISTS profit_percent NUMERIC(10, 4) NOT NULL DEFAULT 0;

    ALTER TABLE orders
      ADD COLUMN IF NOT EXISTS profit_mode TEXT NOT NULL DEFAULT '';

    UPDATE orders
    SET ns_order_number = 'NS-' || LPAD(id::text, 8, '0') || SUBSTR(MD5(id::text || '-' || COALESCE(order_number, '')), 1, 11)
    WHERE ns_order_number IS NULL OR ns_order_number = '';

    CREATE INDEX IF NOT EXISTS idx_orders_user_created
      ON orders(user_id, created_at DESC);

    CREATE INDEX IF NOT EXISTS idx_orders_created_desc
      ON orders(created_at DESC, id DESC);

    CREATE INDEX IF NOT EXISTS idx_orders_user_status
      ON orders(user_id, status);

    CREATE INDEX IF NOT EXISTS idx_orders_order_number
      ON orders(order_number);

    CREATE UNIQUE INDEX IF NOT EXISTS idx_orders_ns_order_number_unique
      ON orders(ns_order_number)
      WHERE ns_order_number <> '';

    CREATE TABLE IF NOT EXISTS notifications (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      type TEXT NOT NULL DEFAULT 'general',
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      event_key TEXT,
      is_read BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE notifications
      ADD COLUMN IF NOT EXISTS type TEXT NOT NULL DEFAULT 'general';

    ALTER TABLE notifications
      ADD COLUMN IF NOT EXISTS event_key TEXT;

    ALTER TABLE notifications
      ADD COLUMN IF NOT EXISTS is_read BOOLEAN NOT NULL DEFAULT FALSE;

    ALTER TABLE notifications
      ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

    CREATE INDEX IF NOT EXISTS idx_notifications_user_created
      ON notifications(user_id, created_at DESC);

    CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_user_event_key_unique
      ON notifications(user_id, event_key)
      WHERE event_key IS NOT NULL;

    CREATE TABLE IF NOT EXISTS deposits (
      id SERIAL PRIMARY KEY,
      deposit_id BIGINT NOT NULL UNIQUE,
      deposit_number TEXT NOT NULL,
      local_order_number TEXT NOT NULL DEFAULT '',
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      method_id TEXT NOT NULL,
      method_name TEXT NOT NULL,
      currency TEXT NOT NULL DEFAULT 'SYP',
      amount DOUBLE PRECISION NOT NULL,
      credit_amount_syp NUMERIC(24, 10) NOT NULL,
      original_amount DOUBLE PRECISION,
      original_currency TEXT NOT NULL DEFAULT 'SYP',
      added_balance NUMERIC(24, 10),
      added_currency TEXT NOT NULL DEFAULT 'SYP',
      applied_exchange_rate DOUBLE PRECISION,
      fees_enabled BOOLEAN NOT NULL DEFAULT FALSE,
      fee_percent DOUBLE PRECISION NOT NULL DEFAULT 0,
      rate DOUBLE PRECISION,
      net_amount DOUBLE PRECISION NOT NULL,
      tx_id TEXT NOT NULL,
      tx_id_normalized TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'pending',
      status_message TEXT NOT NULL DEFAULT '',
      api_verification_status TEXT NOT NULL DEFAULT 'not_checked',
      api_verified_at TIMESTAMPTZ,
      api_last_error TEXT NOT NULL DEFAULT '',
      api_last_response JSONB,
      external_status TEXT NOT NULL DEFAULT 'pending',
      admin_review_status TEXT NOT NULL DEFAULT 'pending_review',
      financial_status TEXT NOT NULL DEFAULT 'uncredited',
      verification_attempts INTEGER NOT NULL DEFAULT 0,
      next_retry_at TIMESTAMPTZ,
      needs_attention BOOLEAN NOT NULL DEFAULT FALSE,
      conflict_reason TEXT NOT NULL DEFAULT '',
      reviewed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      reviewed_by_email TEXT,
      reviewed_at TIMESTAMPTZ,
      rejection_reason TEXT NOT NULL DEFAULT '',
      override_justification TEXT NOT NULL DEFAULT '',
      is_admin_override BOOLEAN NOT NULL DEFAULT FALSE,
      last_upstream_timestamp TIMESTAMPTZ,
      credited BOOLEAN NOT NULL DEFAULT FALSE,
      credited_at TIMESTAMPTZ,
      last_checked_at TIMESTAMPTZ,
      upstream_created_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE deposits
      ADD COLUMN IF NOT EXISTS local_order_number TEXT NOT NULL DEFAULT '';

    ALTER TABLE deposits
      ADD COLUMN IF NOT EXISTS currency TEXT NOT NULL DEFAULT 'SYP';

    ALTER TABLE deposits
      ADD COLUMN IF NOT EXISTS original_amount DOUBLE PRECISION;

    ALTER TABLE deposits
      ADD COLUMN IF NOT EXISTS original_currency TEXT NOT NULL DEFAULT 'SYP';

    ALTER TABLE deposits
      ADD COLUMN IF NOT EXISTS added_balance NUMERIC(24, 10);

    ALTER TABLE deposits
      ADD COLUMN IF NOT EXISTS added_currency TEXT NOT NULL DEFAULT 'SYP';

    ALTER TABLE deposits
      ADD COLUMN IF NOT EXISTS applied_exchange_rate DOUBLE PRECISION;

    ALTER TABLE deposits
      ADD COLUMN IF NOT EXISTS fees_enabled BOOLEAN NOT NULL DEFAULT FALSE;

    ALTER TABLE deposits
      ADD COLUMN IF NOT EXISTS fee_percent DOUBLE PRECISION NOT NULL DEFAULT 0;

    ALTER TABLE deposits
      ADD COLUMN IF NOT EXISTS rate DOUBLE PRECISION;

    ALTER TABLE deposits
      ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pending';

    ALTER TABLE deposits
      ADD COLUMN IF NOT EXISTS status_message TEXT NOT NULL DEFAULT '';

    ALTER TABLE deposits
      ADD COLUMN IF NOT EXISTS api_verification_status TEXT NOT NULL DEFAULT 'not_checked';

    ALTER TABLE deposits
      ADD COLUMN IF NOT EXISTS api_verified_at TIMESTAMPTZ;

    ALTER TABLE deposits
      ADD COLUMN IF NOT EXISTS api_last_error TEXT NOT NULL DEFAULT '';

    ALTER TABLE deposits
      ADD COLUMN IF NOT EXISTS api_last_response JSONB;

    ALTER TABLE deposits
      ADD COLUMN IF NOT EXISTS external_status TEXT NOT NULL DEFAULT 'pending';

    ALTER TABLE deposits
      ADD COLUMN IF NOT EXISTS admin_review_status TEXT NOT NULL DEFAULT 'pending_review';

    ALTER TABLE deposits
      ADD COLUMN IF NOT EXISTS financial_status TEXT NOT NULL DEFAULT 'uncredited';

    ALTER TABLE deposits
      ADD COLUMN IF NOT EXISTS verification_attempts INTEGER NOT NULL DEFAULT 0;

    ALTER TABLE deposits
      ADD COLUMN IF NOT EXISTS next_retry_at TIMESTAMPTZ;

    ALTER TABLE deposits
      ADD COLUMN IF NOT EXISTS needs_attention BOOLEAN NOT NULL DEFAULT FALSE;

    ALTER TABLE deposits
      ADD COLUMN IF NOT EXISTS conflict_reason TEXT NOT NULL DEFAULT '';

    ALTER TABLE deposits
      ADD COLUMN IF NOT EXISTS reviewed_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;

    ALTER TABLE deposits
      ADD COLUMN IF NOT EXISTS reviewed_by_email TEXT;

    ALTER TABLE deposits
      ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;

    ALTER TABLE deposits
      ADD COLUMN IF NOT EXISTS rejection_reason TEXT NOT NULL DEFAULT '';

    ALTER TABLE deposits
      ADD COLUMN IF NOT EXISTS override_justification TEXT NOT NULL DEFAULT '';

    ALTER TABLE deposits
      ADD COLUMN IF NOT EXISTS is_admin_override BOOLEAN NOT NULL DEFAULT FALSE;

    ALTER TABLE deposits
      ADD COLUMN IF NOT EXISTS last_upstream_timestamp TIMESTAMPTZ;

    ALTER TABLE deposits
      ADD COLUMN IF NOT EXISTS credited BOOLEAN NOT NULL DEFAULT FALSE;

    ALTER TABLE deposits
      ADD COLUMN IF NOT EXISTS credited_at TIMESTAMPTZ;

    ALTER TABLE deposits
      ADD COLUMN IF NOT EXISTS last_checked_at TIMESTAMPTZ;

    ALTER TABLE deposits
      ADD COLUMN IF NOT EXISTS upstream_created_at TIMESTAMPTZ;

    ALTER TABLE deposits
      ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

    ALTER TABLE deposits
      ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

    UPDATE deposits
    SET
      local_order_number = CASE
        WHEN COALESCE(local_order_number, '') = '' THEN 'NSD-' || LPAD(id::text, 6, '0')
        ELSE local_order_number
      END,
      original_amount = COALESCE(original_amount, amount),
      original_currency = COALESCE(NULLIF(original_currency, ''), NULLIF(currency, ''), 'SYP'),
      added_balance = COALESCE(added_balance, credit_amount_syp),
      added_currency = COALESCE(NULLIF(added_currency, ''), 'SYP'),
      applied_exchange_rate = COALESCE(applied_exchange_rate, rate),
      external_status = CASE
        WHEN credited = TRUE AND status = 'approved' THEN 'verified'
        WHEN status IN ('unapproved', 'error_not_found', 'rejected') THEN 'rejected'
        ELSE external_status
      END,
      admin_review_status = CASE
        WHEN credited = TRUE AND status = 'approved' THEN 'approved'
        WHEN status IN ('unapproved', 'error_not_found', 'rejected') THEN 'rejected'
        ELSE admin_review_status
      END,
      financial_status = CASE
        WHEN credited = TRUE THEN 'credited'
        WHEN status IN ('unapproved', 'error_not_found', 'rejected') THEN 'rejected_no_credit'
        ELSE 'uncredited'
      END,
      status = CASE
        WHEN status IN ('unapproved', 'error_not_found') THEN 'rejected'
        ELSE status
      END
    WHERE
      local_order_number = ''
      OR original_amount IS NULL
      OR added_balance IS NULL
      OR status IN ('unapproved', 'error_not_found');

    CREATE INDEX IF NOT EXISTS idx_deposits_user_created
      ON deposits(user_id, created_at DESC);

    CREATE INDEX IF NOT EXISTS idx_deposits_status_created
      ON deposits(status, created_at DESC);

    CREATE INDEX IF NOT EXISTS idx_deposits_retry_queue
      ON deposits(next_retry_at)
      WHERE credited = FALSE AND next_retry_at IS NOT NULL;

    CREATE UNIQUE INDEX IF NOT EXISTS idx_deposits_local_order_number_unique
      ON deposits(local_order_number)
      WHERE local_order_number <> '';

    CREATE TABLE IF NOT EXISTS deposit_audit_logs (
      id SERIAL PRIMARY KEY,
      deposit_local_id INTEGER REFERENCES deposits(id) ON DELETE CASCADE,
      deposit_id BIGINT,
      event_type TEXT NOT NULL,
      actor_type TEXT NOT NULL DEFAULT 'system',
      actor_id INTEGER,
      actor_email TEXT,
      summary TEXT NOT NULL,
      details JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_deposit_audit_logs_deposit_id
      ON deposit_audit_logs(deposit_id, created_at ASC, id ASC);

    CREATE INDEX IF NOT EXISTS idx_deposit_audit_logs_local_id
      ON deposit_audit_logs(deposit_local_id, created_at ASC, id ASC);

    CREATE TABLE IF NOT EXISTS app_settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE app_settings
      ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

    CREATE TABLE IF NOT EXISTS admin_sessions (
      token_hash TEXT PRIMARY KEY,
      user_id BIGINT REFERENCES users(id) ON DELETE CASCADE,
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE admin_sessions
      ADD COLUMN IF NOT EXISTS user_id BIGINT REFERENCES users(id) ON DELETE CASCADE;

    ALTER TABLE admin_sessions
      ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

    CREATE TABLE IF NOT EXISTS profit_withdrawals (
      id SERIAL PRIMARY KEY,
      amount_syp NUMERIC(24, 10) NOT NULL CHECK (amount_syp > 0),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_profit_withdrawals_created_desc
      ON profit_withdrawals(created_at DESC, id DESC);

    CREATE TABLE IF NOT EXISTS section_product_packages (
      id SERIAL PRIMARY KEY,
      section_id TEXT NOT NULL,
      product_id BIGINT NOT NULL UNIQUE,
      game_id BIGINT,
      game_name TEXT NOT NULL DEFAULT '',
      package_name TEXT NOT NULL DEFAULT '',
      price DOUBLE PRECISION NOT NULL DEFAULT 0,
      available BOOLEAN NOT NULL DEFAULT FALSE,
      availability TEXT NOT NULL DEFAULT 'unavailable',
      availability_label TEXT NOT NULL DEFAULT '',
      is_active INTEGER NOT NULL DEFAULT 0,
      is_amount BOOLEAN NOT NULL DEFAULT FALSE,
      min_qty INTEGER NOT NULL DEFAULT 1,
      max_qty INTEGER NOT NULL DEFAULT 1,
      image_url TEXT NOT NULL DEFAULT '',
      charging_method TEXT NOT NULL DEFAULT '',
      dynamic_fields JSONB NOT NULL DEFAULT '[]'::jsonb,
      catalog_revision INTEGER,
      raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE section_product_packages
      ADD COLUMN IF NOT EXISTS game_id BIGINT;

    ALTER TABLE section_product_packages
      ADD COLUMN IF NOT EXISTS game_name TEXT NOT NULL DEFAULT '';

    ALTER TABLE section_product_packages
      ADD COLUMN IF NOT EXISTS package_name TEXT NOT NULL DEFAULT '';

    ALTER TABLE section_product_packages
      ADD COLUMN IF NOT EXISTS price DOUBLE PRECISION NOT NULL DEFAULT 0;

    ALTER TABLE section_product_packages
      ADD COLUMN IF NOT EXISTS available BOOLEAN NOT NULL DEFAULT FALSE;

    ALTER TABLE section_product_packages
      ADD COLUMN IF NOT EXISTS availability TEXT NOT NULL DEFAULT 'unavailable';

    ALTER TABLE section_product_packages
      ADD COLUMN IF NOT EXISTS availability_label TEXT NOT NULL DEFAULT '';

    ALTER TABLE section_product_packages
      ADD COLUMN IF NOT EXISTS is_active INTEGER NOT NULL DEFAULT 0;

    ALTER TABLE section_product_packages
      ADD COLUMN IF NOT EXISTS is_amount BOOLEAN NOT NULL DEFAULT FALSE;

    ALTER TABLE section_product_packages
      ADD COLUMN IF NOT EXISTS min_qty INTEGER NOT NULL DEFAULT 1;

    ALTER TABLE section_product_packages
      ADD COLUMN IF NOT EXISTS max_qty INTEGER NOT NULL DEFAULT 1;

    ALTER TABLE section_product_packages
      ADD COLUMN IF NOT EXISTS image_url TEXT NOT NULL DEFAULT '';

    ALTER TABLE section_product_packages
      ADD COLUMN IF NOT EXISTS charging_method TEXT NOT NULL DEFAULT '';

    ALTER TABLE section_product_packages
      ADD COLUMN IF NOT EXISTS dynamic_fields JSONB NOT NULL DEFAULT '[]'::jsonb;

    ALTER TABLE section_product_packages
      ADD COLUMN IF NOT EXISTS catalog_revision INTEGER;

    ALTER TABLE section_product_packages
      ADD COLUMN IF NOT EXISTS raw_payload JSONB NOT NULL DEFAULT '{}'::jsonb;

    ALTER TABLE section_product_packages
      ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

    CREATE INDEX IF NOT EXISTS idx_section_product_packages_section
      ON section_product_packages(section_id, game_id, product_id);

    CREATE TABLE IF NOT EXISTS catalog_cache (
      cache_key TEXT PRIMARY KEY,
      payload JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE catalog_cache
      ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

    CREATE TABLE IF NOT EXISTS support_conversations (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'active',
      ended_at TIMESTAMPTZ,
      ended_seen_at TIMESTAMPTZ,
      last_message_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE support_conversations
      ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active';

    ALTER TABLE support_conversations
      ADD COLUMN IF NOT EXISTS ended_at TIMESTAMPTZ;

    ALTER TABLE support_conversations
      ADD COLUMN IF NOT EXISTS ended_seen_at TIMESTAMPTZ;

    ALTER TABLE support_conversations
      ADD COLUMN IF NOT EXISTS last_message_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

    ALTER TABLE support_conversations
      ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

    CREATE INDEX IF NOT EXISTS idx_support_conversations_user_updated
      ON support_conversations(user_id, updated_at DESC);

    CREATE INDEX IF NOT EXISTS idx_support_conversations_status_updated
      ON support_conversations(status, updated_at DESC);

    CREATE TABLE IF NOT EXISTS support_messages (
      id SERIAL PRIMARY KEY,
      conversation_id INTEGER NOT NULL REFERENCES support_conversations(id) ON DELETE CASCADE,
      sender_role TEXT NOT NULL,
      sender_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      body TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_support_messages_conv_created
      ON support_messages(conversation_id, created_at ASC, id ASC);

    CREATE TABLE IF NOT EXISTS native_auth_exchanges (
      code_hash TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      intent TEXT NOT NULL DEFAULT 'session',
      expires_at TIMESTAMPTZ NOT NULL,
      consumed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_native_auth_exchanges_user
      ON native_auth_exchanges(user_id, expires_at DESC);

    CREATE TABLE IF NOT EXISTS user_fcm_tokens (
      id SERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token TEXT NOT NULL UNIQUE,
      device_id TEXT NOT NULL DEFAULT '',
      platform TEXT NOT NULL DEFAULT 'android',
      app_version TEXT NOT NULL DEFAULT '',
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE user_fcm_tokens
      ADD COLUMN IF NOT EXISTS device_id TEXT NOT NULL DEFAULT '';

    ALTER TABLE user_fcm_tokens
      ADD COLUMN IF NOT EXISTS platform TEXT NOT NULL DEFAULT 'android';

    ALTER TABLE user_fcm_tokens
      ADD COLUMN IF NOT EXISTS app_version TEXT NOT NULL DEFAULT '';

    ALTER TABLE user_fcm_tokens
      ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;

    ALTER TABLE user_fcm_tokens
      ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

    ALTER TABLE user_fcm_tokens
      ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

    CREATE INDEX IF NOT EXISTS idx_user_fcm_tokens_user_active
      ON user_fcm_tokens(user_id, is_active);

    CREATE INDEX IF NOT EXISTS idx_user_fcm_tokens_device
      ON user_fcm_tokens(user_id, device_id)
      WHERE device_id <> '';

    CREATE TABLE IF NOT EXISTS user_notification_preferences (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      deposit_success BOOLEAN NOT NULL DEFAULT TRUE,
      deposit_failed BOOLEAN NOT NULL DEFAULT TRUE,
      order_completed BOOLEAN NOT NULL DEFAULT FALSE,
      order_rejected BOOLEAN NOT NULL DEFAULT FALSE,
      public_broadcast BOOLEAN NOT NULL DEFAULT FALSE,
      private_alert BOOLEAN NOT NULL DEFAULT FALSE,
      low_balance BOOLEAN NOT NULL DEFAULT FALSE,
      low_balance_threshold_syp NUMERIC(24, 10) NOT NULL DEFAULT 0,
      low_balance_notified BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE user_notification_preferences
      ADD COLUMN IF NOT EXISTS deposit_success BOOLEAN NOT NULL DEFAULT TRUE;

    ALTER TABLE user_notification_preferences
      ADD COLUMN IF NOT EXISTS deposit_failed BOOLEAN NOT NULL DEFAULT TRUE;

    ALTER TABLE user_notification_preferences
      ADD COLUMN IF NOT EXISTS order_completed BOOLEAN NOT NULL DEFAULT FALSE;

    ALTER TABLE user_notification_preferences
      ADD COLUMN IF NOT EXISTS order_rejected BOOLEAN NOT NULL DEFAULT FALSE;

    ALTER TABLE user_notification_preferences
      ADD COLUMN IF NOT EXISTS public_broadcast BOOLEAN NOT NULL DEFAULT FALSE;

    ALTER TABLE user_notification_preferences
      ADD COLUMN IF NOT EXISTS private_alert BOOLEAN NOT NULL DEFAULT FALSE;

    ALTER TABLE user_notification_preferences
      ADD COLUMN IF NOT EXISTS low_balance BOOLEAN NOT NULL DEFAULT FALSE;

    ALTER TABLE user_notification_preferences
      ADD COLUMN IF NOT EXISTS low_balance_threshold_syp NUMERIC(24, 10) NOT NULL DEFAULT 0;

    ALTER TABLE user_notification_preferences
      ADD COLUMN IF NOT EXISTS low_balance_notified BOOLEAN NOT NULL DEFAULT FALSE;

    ALTER TABLE user_notification_preferences
      ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

    ALTER TABLE user_notification_preferences
      ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

    DO $$
    BEGIN
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'balance_syp' AND data_type <> 'numeric'
      ) THEN
        ALTER TABLE users ALTER COLUMN balance_syp TYPE NUMERIC(24, 10);
      END IF;
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'transactions' AND column_name = 'amount_syp' AND data_type <> 'numeric'
      ) THEN
        ALTER TABLE transactions ALTER COLUMN amount_syp TYPE NUMERIC(24, 10);
      END IF;
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'orders' AND column_name = 'amount_syp' AND data_type <> 'numeric'
      ) THEN
        ALTER TABLE orders ALTER COLUMN amount_syp TYPE NUMERIC(24, 10);
      END IF;
      IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'deposits' AND column_name = 'credit_amount_syp' AND data_type <> 'numeric'
      ) THEN
        ALTER TABLE deposits ALTER COLUMN credit_amount_syp TYPE NUMERIC(24, 10);
      END IF;
    END $$;

    DO $$
    BEGIN
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_users_balance_non_negative'
      ) THEN
        ALTER TABLE users
          ADD CONSTRAINT chk_users_balance_non_negative CHECK (balance_syp >= 0) NOT VALID;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM users WHERE balance_syp < 0) THEN
        ALTER TABLE users VALIDATE CONSTRAINT chk_users_balance_non_negative;
      END IF;
    END $$;

    DO $$
    DECLARE
      tbl TEXT;
      protected_tables TEXT[] := ARRAY[
        'users',
        'email_verification_codes',
        'refresh_tokens',
        'sessions',
        'password_reset_tokens',
        'password_change_tokens',
        'account_deletion_tokens',
        'transactions',
        'orders',
        'notifications',
        'deposits',
        'deposit_audit_logs',
        'admin_sessions',
        'support_conversations',
        'support_messages',
        'native_auth_exchanges',
        'user_fcm_tokens',
        'user_notification_preferences',
        'profit_withdrawals'
      ];
    BEGIN
      FOREACH tbl IN ARRAY protected_tables LOOP
        IF EXISTS (
          SELECT 1 FROM information_schema.tables
          WHERE table_schema = 'public' AND table_name = tbl
        ) THEN
          EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tbl);
        END IF;
      END LOOP;
    END $$;
  `);
}

export interface SchemaVerificationResult {
  verified: boolean;
  tablesCount: number;
  missingTablesCreated: string[];
  missingColumnsCreated: string[];
}

const EXPECTED_TABLES = [
  'users',
  'email_verification_codes',
  'refresh_tokens',
  'sessions',
  'password_reset_tokens',
  'password_change_tokens',
  'account_deletion_tokens',
  'transactions',
  'orders',
  'notifications',
  'deposits',
  'deposit_audit_logs',
  'app_settings',
  'admin_sessions',
  'section_product_packages',
  'catalog_cache',
  'support_conversations',
  'support_messages',
  'native_auth_exchanges',
  'user_fcm_tokens',
  'user_notification_preferences',
  'profit_withdrawals',
] as const;

export async function ensureDatabaseSchema(): Promise<SchemaVerificationResult> {
  if (!pool) {
    pool = createPool();
  }

  const beforeTablesRes = await pool.query(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
  );
  const beforeColsRes = await pool.query(
    `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'`,
  );

  const beforeTables = new Set(
    beforeTablesRes.rows.map((r) => String(r.table_name)),
  );
  const beforeCols = new Set(
    beforeColsRes.rows.map((r) => `${r.table_name}.${r.column_name}`),
  );

  schemaReadyPromise = runSchemaMigrations(pool).catch((err) => {
    schemaReadyPromise = null;
    throw err;
  });
  await schemaReadyPromise;

  const afterTablesRes = await pool.query(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`,
  );
  const afterColsRes = await pool.query(
    `SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'`,
  );

  const afterTables = new Set(
    afterTablesRes.rows.map((r) => String(r.table_name)),
  );
  const afterCols = new Set(
    afterColsRes.rows.map((r) => `${r.table_name}.${r.column_name}`),
  );

  const missingTablesCreated = Array.from(afterTables).filter(
    (t) => !beforeTables.has(t),
  );
  const missingColumnsCreated = Array.from(afterCols).filter(
    (c) => !beforeCols.has(c),
  );

  const expectedPresentCount = EXPECTED_TABLES.filter((t) =>
    afterTables.has(t),
  ).length;

  return {
    verified: expectedPresentCount === EXPECTED_TABLES.length,
    tablesCount: expectedPresentCount,
    missingTablesCreated,
    missingColumnsCreated,
  };
}

export async function getDb(): Promise<PgPool> {
  if (!pool) {
    pool = createPool();
  }
  if (!schemaReadyPromise) {
    schemaReadyPromise = runSchemaMigrations(pool).catch((err) => {
      schemaReadyPromise = null;
      throw err;
    });
  }
  await schemaReadyPromise;
  return pool;
}

export async function withTransaction<T>(
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const db = await getDb();
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
