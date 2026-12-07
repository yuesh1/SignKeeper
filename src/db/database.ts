import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function openDatabase(dbPath: string): DatabaseSync {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  migrateSchema(db);
  return db;
}

function migrateSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      provider TEXT NOT NULL DEFAULT 'aliyun',
      access_key_id TEXT NOT NULL,
      access_key_secret_enc TEXT NOT NULL,
      region TEXT NOT NULL DEFAULT 'cn-hangzhou',
      default_phone TEXT NOT NULL DEFAULT '',
      default_template_code TEXT NOT NULL DEFAULT '',
      cycle_days INTEGER NOT NULL DEFAULT 150,
      auto_discover INTEGER NOT NULL DEFAULT 1,
      enabled INTEGER NOT NULL DEFAULT 1,
      last_sync_at TEXT,
      last_sync_status TEXT,
      last_sync_message TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS signs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id INTEGER NOT NULL,
      sign_name TEXT NOT NULL,
      audit_status TEXT NOT NULL DEFAULT 'UNKNOWN',
      raw_status TEXT NOT NULL DEFAULT '',
      business_type TEXT NOT NULL DEFAULT '',
      remote_created_at TEXT,
      reject_reason TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      phone_override TEXT,
      template_code_override TEXT,
      template_params_override TEXT,
      cycle_days_override INTEGER,
      last_keepalive_at TEXT,
      next_keepalive_at TEXT,
      last_result_code TEXT,
      last_result_message TEXT,
      consecutive_failures INTEGER NOT NULL DEFAULT 0,
      retry_paused INTEGER NOT NULL DEFAULT 0,
      retry_after TEXT,
      synced_at TEXT NOT NULL,
      UNIQUE(account_id, sign_name),
      FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id INTEGER NOT NULL,
      template_code TEXT NOT NULL,
      template_name TEXT NOT NULL DEFAULT '',
      template_content TEXT NOT NULL DEFAULT '',
      template_type TEXT NOT NULL DEFAULT '',
      audit_status TEXT NOT NULL DEFAULT 'UNKNOWN',
      associated_sign_name TEXT,
      variables_json TEXT NOT NULL DEFAULT '[]',
      variable_rules_json TEXT NOT NULL DEFAULT '{}',
      remote_created_at TEXT,
      synced_at TEXT NOT NULL,
      UNIQUE(account_id, template_code),
      FOREIGN KEY (account_id) REFERENCES accounts(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS keepalive_logs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id INTEGER NOT NULL,
      account_name TEXT NOT NULL,
      provider TEXT NOT NULL,
      sign_id INTEGER,
      sign_name TEXT NOT NULL,
      template_code TEXT NOT NULL DEFAULT '',
      template_params_json TEXT NOT NULL DEFAULT '{}',
      phone_masked TEXT NOT NULL DEFAULT '',
      phone_hash TEXT NOT NULL DEFAULT '',
      phone_enc TEXT NOT NULL DEFAULT '',
      trigger_type TEXT NOT NULL DEFAULT 'manual',
      status TEXT NOT NULL,
      counts_as_keepalive INTEGER NOT NULL DEFAULT 0,
      code TEXT NOT NULL DEFAULT '',
      message TEXT NOT NULL DEFAULT '',
      request_id TEXT,
      biz_id TEXT,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      receipt_status TEXT NOT NULL DEFAULT '',
      receipt_code TEXT NOT NULL DEFAULT '',
      receipt_message TEXT NOT NULL DEFAULT '',
      receipt_receive_date TEXT,
      receipt_checked_at TEXT,
      receipt_content TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS webhooks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      type TEXT NOT NULL,
      url_enc TEXT NOT NULL,
      secret_enc TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      notify_on_success INTEGER NOT NULL DEFAULT 1,
      notify_on_failure INTEGER NOT NULL DEFAULT 1,
      notify_on_warning INTEGER NOT NULL DEFAULT 1,
      last_status TEXT,
      last_sent_at TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS alert_cooldowns (
      alert_key TEXT PRIMARY KEY,
      last_sent_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_signs_account ON signs(account_id);
    CREATE INDEX IF NOT EXISTS idx_signs_next_keepalive ON signs(next_keepalive_at);
    CREATE INDEX IF NOT EXISTS idx_templates_account ON templates(account_id);
    CREATE INDEX IF NOT EXISTS idx_logs_created ON keepalive_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_logs_sign ON keepalive_logs(sign_id);
  `);

  // Safe additive migrations for existing SQLite databases (signs table)
  const signColumns = new Set(
    (db.prepare('PRAGMA table_info(signs)').all() as Array<{ name: string }>).map((c) => c.name)
  );
  let addedRetryPaused = false;
  const signAdditiveCols: Array<[string, string]> = [
    ['consecutive_failures', 'INTEGER NOT NULL DEFAULT 0'],
    ['retry_paused', 'INTEGER NOT NULL DEFAULT 0'],
    ['retry_after', 'TEXT'],
  ];
  for (const [col, def] of signAdditiveCols) {
    if (!signColumns.has(col)) {
      db.exec(`ALTER TABLE signs ADD COLUMN ${col} ${def};`);
      if (col === 'retry_paused') addedRetryPaused = true;
    }
  }

  // Retroactively pause existing signs stuck in deterministic validation errors after upgrade
  if (addedRetryPaused) {
    db.exec(`
      UPDATE signs
      SET retry_paused = 1, consecutive_failures = 1
      WHERE last_result_code IN (
        'isv.TEMPLATE_PARAMS_ILLEGAL',
        'isv.TEMPLATE_MISSING_PARAMETERS',
        'isv.INVALID_PARAMETERS',
        'isv.SMS_TEMPLATE_ILLEGAL',
        'isv.SMS_SIGNATURE_ILLEGAL',
        'isv.SMS_SIGNATURE_SCENE_ILLEGAL',
        'isv.MOBILE_NUMBER_ILLEGAL',
        'isv.PARAM_LENGTH_LIMIT',
        'InvalidAccessKeyId',
        'InvalidAccessKeyId.NotFound',
        'SignatureDoesNotMatch',
        'Forbidden',
        'PRECONDITION_FAILED'
      );
    `);
  }

  // Safe additive migrations for existing SQLite databases (templates table)
  const templateColumns = new Set(
    (db.prepare('PRAGMA table_info(templates)').all() as Array<{ name: string }>).map((c) => c.name)
  );
  if (!templateColumns.has('variable_rules_json')) {
    db.exec("ALTER TABLE templates ADD COLUMN variable_rules_json TEXT NOT NULL DEFAULT '{}';");
  }

  // Safe additive migrations for existing SQLite databases (keepalive_logs table)
  const logColumns = new Set(
    (db.prepare('PRAGMA table_info(keepalive_logs)').all() as Array<{ name: string }>).map((c) => c.name)
  );
  const additiveCols: Array<[string, string]> = [
    ['phone_hash', "TEXT NOT NULL DEFAULT ''"],
    ['phone_enc', "TEXT NOT NULL DEFAULT ''"],
    ['receipt_status', "TEXT NOT NULL DEFAULT ''"],
    ['receipt_code', "TEXT NOT NULL DEFAULT ''"],
    ['receipt_message', "TEXT NOT NULL DEFAULT ''"],
    ['receipt_receive_date', 'TEXT'],
    ['receipt_checked_at', 'TEXT'],
    ['receipt_content', 'TEXT'],
  ];
  for (const [col, def] of additiveCols) {
    if (!logColumns.has(col)) {
      db.exec(`ALTER TABLE keepalive_logs ADD COLUMN ${col} ${def};`);
    }
  }
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_logs_rate_limit ON keepalive_logs(account_id, phone_hash, created_at DESC);'
  );
  db.exec(
    'CREATE INDEX IF NOT EXISTS idx_logs_receipt_pending ON keepalive_logs(receipt_status, created_at DESC);'
  );
}
