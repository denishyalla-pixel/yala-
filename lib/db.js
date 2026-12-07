// Database: stores products, orders, the seller's login and shop settings.
// Uses SQLite (a database kept in a single file) built into Node.js.
'use strict';
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');

const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'shop.db'));

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS admins (
    id            INTEGER PRIMARY KEY,
    email         TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    created_at    INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    admin_id   INTEGER NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );

  -- Prices are stored in the smallest unit (cents) as whole numbers,
  -- so 12.50 is stored as 1250. This avoids rounding errors.
  CREATE TABLE IF NOT EXISTS products (
    id          INTEGER PRIMARY KEY,
    name        TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    price_cents INTEGER NOT NULL,
    stock       INTEGER NOT NULL DEFAULT 0,
    category    TEXT NOT NULL DEFAULT '',
    image       TEXT NOT NULL DEFAULT '',
    active      INTEGER NOT NULL DEFAULT 1,
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
  );

  -- status:         pending_payment | processing | shipped | delivered | cancelled
  -- payment_status: unpaid | paid | refunded
  CREATE TABLE IF NOT EXISTS orders (
    id                INTEGER PRIMARY KEY,
    token             TEXT UNIQUE NOT NULL,
    customer_name     TEXT NOT NULL,
    phone             TEXT NOT NULL,
    email             TEXT NOT NULL DEFAULT '',
    address           TEXT NOT NULL,
    city              TEXT NOT NULL DEFAULT '',
    notes             TEXT NOT NULL DEFAULT '',
    payment_method    TEXT NOT NULL,
    status            TEXT NOT NULL,
    payment_status    TEXT NOT NULL DEFAULT 'unpaid',
    payment_ref       TEXT NOT NULL DEFAULT '',
    stripe_session_id TEXT NOT NULL DEFAULT '',
    currency          TEXT NOT NULL,
    subtotal_cents    INTEGER NOT NULL,
    delivery_cents    INTEGER NOT NULL,
    total_cents       INTEGER NOT NULL,
    tracking_note     TEXT NOT NULL DEFAULT '',
    delivered_by      TEXT NOT NULL DEFAULT '',
    created_at        INTEGER NOT NULL,
    paid_at           INTEGER,
    shipped_at        INTEGER,
    delivered_at      INTEGER,
    cancelled_at      INTEGER
  );
  CREATE INDEX IF NOT EXISTS orders_status ON orders(status);

  -- A copy of each item at the time of purchase (name and price can change later).
  CREATE TABLE IF NOT EXISTS order_items (
    id          INTEGER PRIMARY KEY,
    order_id    INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    product_id  INTEGER,
    name        TEXT NOT NULL,
    price_cents INTEGER NOT NULL,
    qty         INTEGER NOT NULL
  );

  -- The history of each order, shown to the buyer as a timeline.
  CREATE TABLE IF NOT EXISTS order_events (
    id         INTEGER PRIMARY KEY,
    order_id   INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
    status     TEXT NOT NULL,
    note       TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
`);

// Adds a column to an existing table (for shops created before the column existed).
function addColumn(table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!columns.includes(column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}
addColumn('products', 'sizes', "TEXT NOT NULL DEFAULT ''");   // e.g. "S,M,L,XL" or "40,41,42"
addColumn('order_items', 'size', "TEXT NOT NULL DEFAULT ''");  // the size the buyer chose

// Runs several database changes as one unit: either all happen or none do.
function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

const DEFAULT_SETTINGS = {
  shop_name: 'My Shop',
  tagline: 'Quality items, delivered to your door',
  currency: 'USD',
  delivery_fee: '500',          // in cents
  free_delivery_over: '0',      // in cents, 0 = never free
  card_enabled: '1',
  cod_enabled: '1',             // cash / pay on delivery
  contact_email: '',
  contact_phone: '',
  shop_address: '',
  notify_email: '',             // where new-order emails go
  about: 'Welcome to our shop! Browse our items and order online. We deliver to your door.',
  delivery_info: 'Delivery usually takes 2–5 working days. We will call you before we deliver.',
};

function getSettings() {
  const s = { ...DEFAULT_SETTINGS };
  for (const row of db.prepare('SELECT key, value FROM settings').all()) s[row.key] = row.value;
  return s;
}

function saveSettings(values) {
  const stmt = db.prepare(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
  );
  tx(() => {
    for (const [key, value] of Object.entries(values)) {
      if (key in DEFAULT_SETTINGS) stmt.run(key, String(value));
    }
  });
}

// Put a few example items in the shop the very first time it runs.
function seedExamples() {
  if (getSettings().seeded) return;
  const now = Date.now();
  const add = db.prepare(`INSERT INTO products (name, description, price_cents, stock, category, created_at, updated_at)
                          VALUES (?, ?, ?, ?, ?, ?, ?)`);
  tx(() => {
    if (db.prepare('SELECT COUNT(*) AS n FROM products').get().n === 0) {
      add.run('Handmade Mug', 'Ceramic mug, holds 350 ml. Dishwasher safe.', 1200, 10, 'Kitchen', now, now);
      add.run('Canvas Tote Bag', 'Strong cotton tote bag, printed by hand.', 1800, 15, 'Bags', now, now);
      add.run('Scented Candle', 'Vanilla scent, burns for about 30 hours.', 950, 3, 'Home', now, now);
    }
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('seeded', '1')").run();
  });
}

module.exports = { db, tx, getSettings, saveSettings, seedExamples, DEFAULT_SETTINGS, DATA_DIR, UPLOAD_DIR };
