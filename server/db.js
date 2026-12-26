import { DatabaseSync } from "node:sqlite";
import { databaseStartupMessage, prepareDatabaseFile, resolveDatabasePath } from "./database-path.js";

export const dbPath = prepareDatabaseFile(resolveDatabasePath());
const startup = databaseStartupMessage(dbPath);
export const storageStatus = () => ({ warning: startup.warning, onVolume: startup.onVolume });
console.log(`Desk database: ${startup.path}`);
if (startup.warning) console.warn(startup.warning);

export const db = new DatabaseSync(dbPath);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    user_id TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS customers (
    id INTEGER PRIMARY KEY,
    owner_id INTEGER NOT NULL DEFAULT 0,
    chassis TEXT NOT NULL,
    registration TEXT,
    name TEXT NOT NULL,
    mobile TEXT,
    model TEXT,
    warranty_end TEXT,
    last_service TEXT,
    extended_end TEXT,
    next_service TEXT,
    source TEXT,
    updated_at TEXT NOT NULL,
    UNIQUE(owner_id, chassis)
  );

  CREATE TABLE IF NOT EXISTS campaigns (
    id INTEGER PRIMARY KEY,
    owner_id INTEGER NOT NULL DEFAULT 0,
    name TEXT NOT NULL,
    audience TEXT NOT NULL,
    status TEXT NOT NULL,
    sent_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    sent_at TEXT
  );

  CREATE TABLE IF NOT EXISTS booking_tokens (
    token TEXT PRIMARY KEY,
    customer_id INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (customer_id) REFERENCES customers(id)
  );

  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY,
    customer_id INTEGER NOT NULL,
    direction TEXT NOT NULL,
    body TEXT NOT NULL,
    booking_token TEXT,
    campaign_id INTEGER,
    wa_id TEXT,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL,
    FOREIGN KEY (customer_id) REFERENCES customers(id)
  );

  CREATE TABLE IF NOT EXISTS bookings (
    id INTEGER PRIMARY KEY,
    customer_id INTEGER NOT NULL,
    slot_date TEXT NOT NULL,
    slot_time TEXT NOT NULL,
    status TEXT NOT NULL,
    arrival TEXT NOT NULL DEFAULT 'waiting',
    confirmed_at TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (customer_id) REFERENCES customers(id)
  );

  CREATE TABLE IF NOT EXISTS thread_reads (
    customer_id INTEGER PRIMARY KEY,
    last_read_id INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS user_settings (
    user_id INTEGER NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (user_id, key)
  );

  CREATE TABLE IF NOT EXISTS upload_keys (
    id INTEGER PRIMARY KEY,
    owner_id INTEGER NOT NULL,
    key_hash TEXT NOT NULL UNIQUE,
    key_prefix TEXT NOT NULL,
    label TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_used_at TEXT,
    revoked INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS team_numbers (
    id INTEGER PRIMARY KEY,
    owner_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    mobile TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    UNIQUE(owner_id, mobile)
  );

  CREATE TABLE IF NOT EXISTS staff_alert_log (
    id INTEGER PRIMARY KEY,
    booking_id INTEGER,
    customer_id INTEGER,
    team_number_id INTEGER,
    mobile TEXT NOT NULL,
    kind TEXT NOT NULL,
    template_name TEXT NOT NULL,
    body TEXT NOT NULL,
    staff_url TEXT,
    wa_id TEXT,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS botspace_templates (
    name TEXT NOT NULL,
    language TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT '',
    body TEXT NOT NULL DEFAULT '',
    buttons TEXT NOT NULL DEFAULT '',
    provider_id TEXT NOT NULL DEFAULT '',
    synced_at TEXT NOT NULL,
    PRIMARY KEY (name, language)
  );

  CREATE TABLE IF NOT EXISTS due_reminder_sends (
    customer_id INTEGER NOT NULL,
    due_date TEXT NOT NULL,
    template_name TEXT NOT NULL,
    sent_at TEXT NOT NULL,
    PRIMARY KEY (customer_id, due_date, template_name),
    FOREIGN KEY (customer_id) REFERENCES customers(id)
  );
`);

function columnNames(table) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name);
}

function tableSql(table) {
  const row = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  return row ? row.sql : "";
}

function ensureColumn(table, name, definition) {
  if (!columnNames(table).includes(name)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${definition}`);
  }
}

ensureColumn("customers", "owner_id", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("campaigns", "owner_id", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("bookings", "arrival", "TEXT NOT NULL DEFAULT 'waiting'");
ensureColumn("bookings", "confirmed_at", "TEXT");
ensureColumn("bookings", "closed_at", "TEXT");
ensureColumn("bookings", "contact_status", "TEXT NOT NULL DEFAULT ''");
ensureColumn("bookings", "contacted_at", "TEXT");
ensureColumn("bookings", "contact_token", "TEXT");
ensureColumn("bookings", "arrival_token", "TEXT");
ensureColumn("bookings", "staff_booking_alert_at", "TEXT");
ensureColumn("bookings", "staff_today_alert_at", "TEXT");
ensureColumn("bookings", "staff_showup_alert_at", "TEXT");
ensureColumn("bookings", "follow_up_reminder_at", "TEXT");
ensureColumn("bookings", "follow_up_sent_at", "TEXT");
ensureColumn("bookings", "confirmation_sent_at", "TEXT");
ensureColumn("bookings", "confirmation_status", "TEXT");
ensureColumn("bookings", "assigned_team_number_id", "INTEGER");
ensureColumn("bookings", "assigned_name", "TEXT");
ensureColumn("bookings", "assigned_mobile", "TEXT");
ensureColumn("bookings", "callback_open", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("bookings", "callback_next_at", "TEXT");
ensureColumn("bookings", "callback_last_at", "TEXT");
ensureColumn("messages", "template_name", "TEXT");
ensureColumn("staff_alert_log", "error", "TEXT");

// Customer bookings used to be stored as confirmed without a staff confirm step.
db.exec(`
  UPDATE bookings
  SET status = 'booked', arrival = COALESCE(NULLIF(arrival, ''), 'waiting')
  WHERE status = 'confirmed' AND (confirmed_at IS NULL OR confirmed_at = '')
`);

if (!/UNIQUE\s*\(\s*owner_id\s*,\s*chassis\s*\)/i.test(tableSql("customers"))) {
  db.exec(`
    PRAGMA foreign_keys = OFF;
    CREATE TABLE customers_owned (
      id INTEGER PRIMARY KEY,
      owner_id INTEGER NOT NULL DEFAULT 0,
      chassis TEXT NOT NULL,
      registration TEXT,
      name TEXT NOT NULL,
      mobile TEXT,
      model TEXT,
      warranty_end TEXT,
      last_service TEXT,
      extended_end TEXT,
      next_service TEXT,
      source TEXT,
      updated_at TEXT NOT NULL,
      UNIQUE(owner_id, chassis)
    );
    INSERT INTO customers_owned (
      id, owner_id, chassis, registration, name, mobile, model, warranty_end, last_service, extended_end, next_service, source, updated_at
    )
    SELECT id, COALESCE(owner_id, 0), chassis, registration, name, mobile, model, warranty_end, last_service, extended_end, next_service, source, updated_at
    FROM customers;
    DROP TABLE customers;
    ALTER TABLE customers_owned RENAME TO customers;
    PRAGMA foreign_keys = ON;
  `);
}

// Added after the table rebuild above, which only knows the original columns.
ensureColumn("customers", "opted_out", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("customers", "mobile_bad", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("customers", "last_visit", "TEXT");
ensureColumn("customers", "snooze_until", "TEXT");
ensureColumn("customers", "language", "TEXT");
ensureColumn("customers", "note", "TEXT");
ensureColumn("customers", "note_by", "TEXT");
ensureColumn("customers", "note_at", "TEXT");
ensureColumn("customers", "assigned_to", "INTEGER");
ensureColumn("customers", "chat_done_id", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("customers", "failed_done_id", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("bookings", "arrived_at", "TEXT");
ensureColumn("bookings", "transport", "TEXT NOT NULL DEFAULT 'drive'");
ensureColumn("bookings", "follow_up_attempts", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("bookings", "follow_up_last_at", "TEXT");
ensureColumn("messages", "error", "TEXT");
ensureColumn("messages", "sent_by", "TEXT");
ensureColumn("users", "token_version", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("staff_alert_log", "attempts", "INTEGER NOT NULL DEFAULT 1");
ensureColumn("campaigns", "failed_count", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("campaigns", "skipped_count", "INTEGER NOT NULL DEFAULT 0");
ensureColumn("customers", "assigned_cre", "INTEGER");
ensureColumn("bookings", "advisor_id", "INTEGER");
ensureColumn("bookings", "advisor_name", "TEXT NOT NULL DEFAULT ''");
ensureColumn("bookings", "mechanic_id", "INTEGER");
ensureColumn("bookings", "mechanic_name", "TEXT NOT NULL DEFAULT ''");
ensureColumn("bookings", "repeat_cleared_by", "TEXT NOT NULL DEFAULT ''");
ensureColumn("users", "team_number_id", "INTEGER");

db.exec(`
  CREATE TABLE IF NOT EXISTS reminder_attempts (
    customer_id INTEGER NOT NULL,
    due_date TEXT NOT NULL,
    template_name TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    last_attempt_at TEXT NOT NULL,
    PRIMARY KEY (customer_id, due_date, template_name)
  );

  CREATE TABLE IF NOT EXISTS call_logs (
    id INTEGER PRIMARY KEY,
    customer_id INTEGER NOT NULL,
    user_id INTEGER,
    user_name TEXT NOT NULL DEFAULT '',
    result TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    callback_on TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (customer_id) REFERENCES customers(id)
  );

  CREATE TABLE IF NOT EXISTS workshop_staff (
    id INTEGER PRIMARY KEY,
    owner_id INTEGER NOT NULL,
    role TEXT NOT NULL,
    name TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS cre_leads (
    id INTEGER PRIMARY KEY,
    customer_id INTEGER NOT NULL,
    team_number_id INTEGER NOT NULL,
    cre_name TEXT NOT NULL,
    cre_mobile TEXT NOT NULL,
    token TEXT NOT NULL UNIQUE,
    reason TEXT NOT NULL DEFAULT '',
    assigned_by TEXT NOT NULL DEFAULT '',
    result TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    result_at TEXT,
    closed_at TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS feedback (
    id INTEGER PRIMARY KEY,
    booking_id INTEGER NOT NULL UNIQUE,
    customer_id INTEGER NOT NULL,
    token TEXT NOT NULL UNIQUE,
    attempts INTEGER NOT NULL DEFAULT 0,
    last_try_at TEXT,
    sent_at TEXT,
    rating INTEGER,
    comment TEXT NOT NULL DEFAULT '',
    rated_at TEXT,
    solved_at TEXT,
    solved_by TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_leads_customer ON cre_leads(customer_id, id);
  CREATE INDEX IF NOT EXISTS idx_feedback_customer ON feedback(customer_id);
  CREATE INDEX IF NOT EXISTS idx_messages_customer ON messages(customer_id, id);
  CREATE INDEX IF NOT EXISTS idx_messages_wa ON messages(wa_id);
  CREATE INDEX IF NOT EXISTS idx_bookings_customer ON bookings(customer_id, id);
  CREATE INDEX IF NOT EXISTS idx_bookings_slot ON bookings(slot_date, slot_time);
  CREATE INDEX IF NOT EXISTS idx_tokens_customer ON booking_tokens(customer_id);
  CREATE INDEX IF NOT EXISTS idx_calls_customer ON call_logs(customer_id, id);
  CREATE INDEX IF NOT EXISTS idx_alerts_booking ON staff_alert_log(booking_id, kind, mobile);
`);

ensureColumn("call_logs", "callback_time", "TEXT");
// Numbers can be used again after a delete, so bookings of a CRE who was removed must not point at the next one.
db.exec("UPDATE bookings SET assigned_team_number_id = NULL WHERE assigned_team_number_id NOT IN (SELECT id FROM team_numbers)");

const defaults = {
  dealership: "Akar Tata, Jaipur, Rajasthan",
  whatsappName: "Akar Tata Service",
  reminderWindowDays: "30",
  serviceIntervalDays: "180",
  publicBaseUrl: process.env.PUBLIC_BASE_URL || "http://127.0.0.1:3000",
  slotTimes: "09:30,11:00,15:30",
  slotCapacity: "3",
  dayCapacity: "",
  weeklyOff: "0",
  closedDates: "",
  reminderFromHour: "9",
  reminderUntilHour: "20",
  dueSoonTemplate: "",
  overdueTemplate: "",
  pickupOffered: "0",
  workshopPhone: "",
  mapsUrl: "",
  feedbackOn: "0",
};

const insertSetting = db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)");
Object.entries(defaults).forEach(([key, value]) => insertSetting.run(key, value));

const previousDealership = "Akar Tata, Pune";
db.prepare("UPDATE settings SET value = ? WHERE key = 'dealership' AND value = ?").run(
  defaults.dealership,
  previousDealership
);
db.prepare("UPDATE user_settings SET value = ? WHERE key = 'dealership' AND value = ?").run(
  defaults.dealership,
  previousDealership
);

export function getSetting(key) {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key);
  return row ? row.value : "";
}

export function setSetting(key, value) {
  db.prepare(
    "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
  ).run(key, String(value));
}

export function ensureUserSettings(userId) {
  const insert = db.prepare("INSERT OR IGNORE INTO user_settings (user_id, key, value) VALUES (?, ?, ?)");
  Object.entries({
    ...defaults,
    publicBaseUrl: getSetting("publicBaseUrl") || defaults.publicBaseUrl,
    dealership: getSetting("dealership") || defaults.dealership,
    whatsappName: getSetting("whatsappName") || defaults.whatsappName,
    reminderWindowDays: getSetting("reminderWindowDays") || defaults.reminderWindowDays,
    serviceIntervalDays: getSetting("serviceIntervalDays") || defaults.serviceIntervalDays,
  }).forEach(([key, value]) => insert.run(userId, key, value));
}

// Reuse compiled queries. Lists run the same few lookups once per customer.
const compile = db.prepare.bind(db);
const compiled = new Map();
db.prepare = (sql) => {
  let statement = compiled.get(sql);
  if (!statement) {
    statement = compile(sql);
    compiled.set(sql, statement);
  }
  return statement;
};

const settingsCache = new Map();

export function getUserSettings(userId) {
  const cached = settingsCache.get(Number(userId));
  if (cached) return cached;
  ensureUserSettings(userId);
  const rows = db.prepare("SELECT key, value FROM user_settings WHERE user_id = ?").all(userId);
  const settings = Object.freeze(Object.fromEntries(rows.map((row) => [row.key, row.value])));
  settingsCache.set(Number(userId), settings);
  return settings;
}

export function transaction(work) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function setUserSetting(userId, key, value) {
  db.prepare(
    "INSERT INTO user_settings (user_id, key, value) VALUES (?, ?, ?) ON CONFLICT(user_id, key) DO UPDATE SET value = excluded.value"
  ).run(userId, key, String(value));
  settingsCache.delete(Number(userId));
}

export function assignOrphanRows(ownerId) {
  db.prepare("UPDATE customers SET owner_id = ? WHERE owner_id = 0").run(ownerId);
  db.prepare("UPDATE campaigns SET owner_id = ? WHERE owner_id = 0").run(ownerId);
}

export function nowIso() {
  return new Date().toISOString();
}

// A STOP must outlive the customer record: deleting someone and uploading the list again must not restart messages.
db.exec("CREATE TABLE IF NOT EXISTS stopped_mobiles (owner_id INTEGER NOT NULL, mobile TEXT NOT NULL, PRIMARY KEY (owner_id, mobile))");
const lastTen = (mobile) => String(mobile || "").replace(/\D/g, "").slice(-10);

export function rememberStop(ownerId, mobile) {
  if (lastTen(mobile)) db.prepare("INSERT OR IGNORE INTO stopped_mobiles (owner_id, mobile) VALUES (?, ?)").run(ownerId, lastTen(mobile));
}

export function forgetStop(ownerId, mobile) {
  db.prepare("DELETE FROM stopped_mobiles WHERE owner_id = ? AND mobile = ?").run(ownerId, lastTen(mobile));
}

export function mobileStopped(ownerId, mobile) {
  return Boolean(db.prepare("SELECT 1 FROM stopped_mobiles WHERE owner_id = ? AND mobile = ?").get(ownerId, lastTen(mobile)));
}
