// The web server: sends pages to browsers and answers their requests (the "API").
'use strict';
try { process.loadEnvFile(); } catch { /* no .env file: use defaults */ }

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const express = require('express');
const multer = require('multer');

const { db, tx, getSettings, saveSettings, seedExamples, DEFAULT_SETTINGS, UPLOAD_DIR } = require('./lib/db');
const auth = require('./lib/auth');
const orders = require('./lib/orders');
const payments = require('./lib/payments');
const notify = require('./lib/notify');
const { readXlsx } = require('./lib/xlsx');
const { UserError, toMinor, minorFactor, isValidCurrency, clean, orderNumber, rateLimit } = require('./lib/util');

const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';
const app = express();

app.disable('x-powered-by');
// Set TRUST_PROXY=1 when the site runs behind a hosting provider's proxy (Render, Railway, etc.).
if (process.env.TRUST_PROXY) app.set('trust proxy', 1);

// ---------- Security headers ----------
app.use((req, res, next) => {
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; img-src 'self' data: blob: https:; style-src 'self'; script-src 'self'; " +
    "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  if (IS_PROD) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  next();
});

const baseUrl = (req) => (process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');

// ---------- Stripe webhook (Stripe tells us when a payment succeeds) ----------
// Must read the raw body, so it comes before express.json().
app.post('/webhooks/stripe', express.raw({ type: 'application/json' }), (req, res) => {
  if (!payments.enabled) return res.status(404).end();
  let event;
  try {
    event = payments.readWebhook(req.body, req.get('stripe-signature'));
  } catch (err) {
    console.error('Stripe webhook rejected:', err.message);
    return res.status(400).send('Bad signature');
  }
  const session = event.data.object;
  const order = orders.getById(Number(session.metadata?.order_id));
  if (order && session.id === order.stripe_session_id) {
    if (event.type === 'checkout.session.completed' && session.payment_status === 'paid') {
      if (orders.markPaid(order.id, session.payment_intent)) notify.orderConfirmed(orders.getById(order.id), baseUrl(req));
    } else if (event.type === 'checkout.session.expired' && order.status === 'pending_payment') {
      orders.cancelOrder(order.id, 'Payment was not completed in time, so the order was cancelled.');
    }
  }
  res.json({ received: true });
});

app.use(express.json({ limit: '100kb' }));

// Basic protection against other websites sending requests on someone's behalf.
app.use('/api', (req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD') return next();
  const origin = req.get('origin');
  if (origin) {
    let host = '';
    try { host = new URL(origin).host; } catch { /* invalid */ }
    if (host !== req.get('host')) return res.status(403).json({ error: 'Request blocked.' });
  }
  next();
});

app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '7d' }));
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

// ======================================================================
// PUBLIC API (used by buyers)
// ======================================================================

app.get('/api/shop', (req, res) => {
  const s = getSettings();
  res.json({
    name: s.shop_name,
    tagline: s.tagline,
    currency: s.currency,
    deliveryFee: Number(s.delivery_fee),
    freeDeliveryOver: Number(s.free_delivery_over),
    cardEnabled: s.card_enabled === '1',
    codEnabled: s.cod_enabled === '1',
    paymentMode: payments.mode,
    contactEmail: s.contact_email,
    contactPhone: s.contact_phone,
    address: s.shop_address,
    about: s.about,
    deliveryInfo: s.delivery_info,
  });
});

const PRODUCT_FIELDS = 'id, name, description, price_cents, stock, category, image, sizes';

app.get('/api/products', (req, res) => {
  const q = clean(req.query.q, 100);
  const category = clean(req.query.category, 50);
  const sorts = { newest: 'id DESC', price_asc: 'price_cents ASC', price_desc: 'price_cents DESC', name: 'name COLLATE NOCASE' };
  let sql = `SELECT ${PRODUCT_FIELDS} FROM products WHERE active = 1`;
  const params = [];
  if (q) { sql += ' AND (name LIKE ? OR description LIKE ? OR category LIKE ?)'; params.push(`%${q}%`, `%${q}%`, `%${q}%`); }
  if (category) { sql += ' AND category = ?'; params.push(category); }
  sql += ` ORDER BY (stock > 0) DESC, ${sorts[req.query.sort] || sorts.newest}`;
  res.json(db.prepare(sql).all(...params));
});

app.get('/api/categories', (req, res) => {
  res.json(db.prepare("SELECT DISTINCT category FROM products WHERE active = 1 AND category <> '' ORDER BY category").all().map((r) => r.category));
});

app.get('/api/products/:id', (req, res) => {
  const p = db.prepare(`SELECT ${PRODUCT_FIELDS} FROM products WHERE id = ? AND active = 1`).get(Number(req.params.id));
  if (!p) throw new UserError('This item was not found.', 404);
  res.json(p);
});

// Starts a Stripe payment page (or the demo page) for an order that is waiting for payment.
async function startPayment(order, req) {
  if (!payments.enabled) return `/pay-demo.html?t=${order.token}`;
  if (order.stripe_session_id) await payments.expireCheckout(order.stripe_session_id); // only one payment page at a time
  const session = await payments.createCheckout(order, orders.getItems(order.id), baseUrl(req));
  db.prepare('UPDATE orders SET stripe_session_id = ? WHERE id = ?').run(session.id, order.id);
  return session.url;
}

const orderLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30 });

app.post('/api/orders', orderLimiter, async (req, res) => {
  const order = orders.createOrder(req.body || {});
  if (order.payment_method === 'cod') {
    notify.orderConfirmed(order, baseUrl(req));
    return res.json({ token: order.token, number: orderNumber(order), redirectUrl: `/order.html?t=${order.token}` });
  }
  try {
    const url = await startPayment(order, req);
    res.json({ token: order.token, number: orderNumber(order), redirectUrl: url });
  } catch (err) {
    console.error('Could not start payment:', err.message);
    orders.cancelOrder(order.id, 'The payment could not be started.');
    throw new UserError('We could not start the payment. Please try again, or choose pay on delivery.', 502);
  }
});

function findOrderByToken(token) {
  const order = orders.getByToken(token);
  if (!order) throw new UserError('Order not found. Please check your link.', 404);
  return order;
}

app.get('/api/orders/:token', async (req, res) => {
  let order = findOrderByToken(req.params.token);
  // If the buyer has just paid, ask Stripe directly (in case the webhook is slow or not set up).
  if (order.status === 'pending_payment' && order.stripe_session_id && payments.enabled) {
    try {
      const session = await payments.getCheckout(order.stripe_session_id);
      if (session.payment_status === 'paid' && orders.markPaid(order.id, session.payment_intent)) {
        order = orders.getById(order.id);
        notify.orderConfirmed(order, baseUrl(req));
      }
    } catch (err) {
      console.error('Could not check payment with Stripe:', err.message);
    }
  }
  res.json(orders.publicView(order));
});

app.post('/api/orders/:token/pay', orderLimiter, async (req, res) => {
  const order = findOrderByToken(req.params.token);
  if (order.status !== 'pending_payment') throw new UserError('This order does not need payment.');
  try {
    res.json({ redirectUrl: await startPayment(order, req) });
  } catch (err) {
    console.error('Could not start payment:', err.message);
    throw new UserError('We could not start the payment. Please try again in a moment.', 502);
  }
});

// Demo mode only: pretend the payment succeeded.
app.post('/api/orders/:token/demo-pay', (req, res) => {
  if (payments.enabled) throw new UserError('Not available.', 404);
  const order = findOrderByToken(req.params.token);
  if (order.status !== 'pending_payment') throw new UserError('This order does not need payment.');
  if (orders.markPaid(order.id, 'demo')) notify.orderConfirmed(orders.getById(order.id), baseUrl(req));
  res.json(orders.publicView(orders.getById(order.id)));
});

app.post('/api/orders/:token/cancel', async (req, res) => {
  const order = findOrderByToken(req.params.token);
  if (order.status !== 'pending_payment') throw new UserError('Please contact the shop to cancel this order.');
  if (payments.enabled && order.stripe_session_id) await payments.expireCheckout(order.stripe_session_id);
  res.json(orders.publicView(orders.cancelOrder(order.id, 'Cancelled by the buyer before paying.')));
});

app.post('/api/orders/:token/confirm-delivery', (req, res) => {
  const order = orders.confirmDelivery(findOrderByToken(req.params.token).id);
  notify.orderDelivered(order, baseUrl(req));
  res.json(orders.publicView(order));
});

// Find an order using its number + phone number.
app.post('/api/track', rateLimit({ windowMs: 15 * 60 * 1000, max: 20 }), (req, res) => {
  const number = Number(req.body?.number);
  const phoneDigits = String(req.body?.phone || '').replace(/\D/g, '');
  const order = Number.isInteger(number) ? orders.getById(number - 1000) : null;
  if (!order || phoneDigits.length < 6 || order.phone.replace(/\D/g, '') !== phoneDigits) {
    throw new UserError('No order matches that number and phone. Please check and try again.', 404);
  }
  res.json({ token: order.token });
});

// ======================================================================
// SELLER (ADMIN) API — everything below needs a login
// ======================================================================
const admin = express.Router();

admin.post('/login', rateLimit({ windowMs: 15 * 60 * 1000, max: 10, message: 'Too many login attempts. Please wait 15 minutes.' }), (req, res) => {
  const email = clean(req.body?.email, 200).toLowerCase();
  const row = db.prepare('SELECT * FROM admins WHERE email = ?').get(email);
  if (!row || !auth.verifyPassword(String(req.body?.password || ''), row.password_hash)) {
    throw new UserError('Wrong email or password.', 401);
  }
  auth.createSession(res, row.id, IS_PROD);
  res.json({ ok: true });
});

admin.post('/logout', (req, res) => {
  auth.destroySession(req, res);
  res.json({ ok: true });
});

admin.use(auth.requireAdmin);

admin.get('/me', (req, res) => {
  res.json({ email: req.admin.email, paymentMode: payments.mode, emailEnabled: notify.emailEnabled });
});

admin.get('/stats', (req, res) => {
  const count = (where, ...p) => db.prepare(`SELECT COUNT(*) AS n FROM orders WHERE ${where}`).get(...p).n;
  const revenue = (where, ...p) => db.prepare(`SELECT COALESCE(SUM(total_cents), 0) AS t FROM orders WHERE payment_status = 'paid' AND ${where}`).get(...p).t;
  const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0);
  const days30 = Date.now() - 30 * 24 * 60 * 60 * 1000;
  res.json({
    toSend: count("status = 'processing'"),
    outForDelivery: count("status = 'shipped'"),
    waitingPayment: count("status = 'pending_payment'"),
    unpaidDelivered: count("status = 'delivered' AND payment_status = 'unpaid'"),
    ordersToday: count("created_at >= ? AND status <> 'cancelled'", startOfDay.getTime()),
    revenue30: revenue('paid_at >= ?', days30),
    revenueAll: revenue('1 = 1'),
    lowStock: db.prepare('SELECT id, name, stock FROM products WHERE active = 1 AND stock <= 3 ORDER BY stock, name').all(),
    recent: listOrders({ limit: 8 }),
  });
});

// ---------- Products ----------
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } });

// Check the file really is an image by looking at its first bytes.
function imageType(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (buf.subarray(0, 4).toString('latin1') === 'RIFF' && buf.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  if (buf.subarray(0, 4).toString('latin1') === 'GIF8') return 'gif';
  return null;
}

function saveImage(file) {
  const type = imageType(file.buffer);
  if (!type) throw new UserError('The picture must be a JPG, PNG, WEBP or GIF image.');
  const name = `${crypto.randomBytes(12).toString('hex')}.${type}`;
  fs.writeFileSync(path.join(UPLOAD_DIR, name), file.buffer);
  return `/uploads/${name}`;
}

function deleteImage(url) {
  if (!url || !url.startsWith('/uploads/')) return;
  fs.rm(path.join(UPLOAD_DIR, path.basename(url)), { force: true }, () => {});
}

// "s, M ,m, L" -> "S,M,L" (sizes are separated by commas or slashes)
function cleanSizes(text) {
  const seen = new Set();
  for (const part of String(text ?? '').split(/[,/|;]/)) {
    const size = part.trim().slice(0, 20);
    if (size && ![...seen].some((s) => s.toLowerCase() === size.toLowerCase())) seen.add(size);
  }
  if (seen.size > 40) throw new UserError('Too many sizes (40 at most).');
  return [...seen].join(',');
}

function productInput(body) {
  const currency = getSettings().currency;
  const p = {
    name: clean(body.name, 120),
    description: clean(body.description, 3000),
    price_cents: toMinor(body.price, currency),
    stock: Number(body.stock),
    category: clean(body.category, 50),
    sizes: cleanSizes(body.sizes),
    active: body.active === '1' || body.active === 'true' || body.active === true ? 1 : 0,
  };
  if (!p.name) throw new UserError('Please give the item a name.');
  if (!Number.isFinite(p.price_cents)) throw new UserError('Please enter a valid price.');
  if (!Number.isInteger(p.stock) || p.stock < 0 || p.stock > 1000000) throw new UserError('Stock must be a whole number (0 or more).');
  return p;
}

admin.get('/products', (req, res) => {
  res.json(db.prepare(`SELECT p.*, (SELECT COALESCE(SUM(oi.qty), 0) FROM order_items oi JOIN orders o ON o.id = oi.order_id
                       WHERE oi.product_id = p.id AND o.status <> 'cancelled') AS sold
                       FROM products p ORDER BY p.id DESC`).all());
});

admin.get('/products/:id', (req, res) => {
  const p = db.prepare('SELECT * FROM products WHERE id = ?').get(Number(req.params.id));
  if (!p) throw new UserError('Item not found.', 404);
  res.json(p);
});

admin.post('/products', upload.single('image'), (req, res) => {
  const p = productInput(req.body);
  const image = req.file ? saveImage(req.file) : '';
  const now = Date.now();
  const r = insertProduct({ ...p, image });
  res.json(db.prepare('SELECT * FROM products WHERE id = ?').get(Number(r.lastInsertRowid)));
});

function insertProduct(p) {
  const now = Date.now();
  return db.prepare(`INSERT INTO products (name, description, price_cents, stock, category, sizes, image, active, created_at, updated_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(p.name, p.description, p.price_cents, p.stock, p.category, p.sizes, p.image, p.active, now, now);
}

// Reads an Excel (.xlsx) file and sends back its cells, so the browser can import it like a CSV.
admin.post('/products/read-sheet', upload.single('file'), (req, res) => {
  const buf = req.file?.buffer;
  if (!buf || buf.length < 4) throw new UserError('Please choose a file.');
  if (buf[0] === 0xd0 && buf[1] === 0xcf) {
    throw new UserError('This is an old Excel file (.xls). Please save it as "Excel Workbook (.xlsx)" or as CSV and try again.');
  }
  if (buf[0] !== 0x50 || buf[1] !== 0x4b) throw new UserError('This is not an Excel workbook.');
  res.json({ table: readXlsx(buf) });
});

// Add many items at once from a spreadsheet (the browser turns the file into rows).
admin.post('/products/import', (req, res) => {
  const rows = req.body?.rows;
  if (!Array.isArray(rows) || rows.length === 0) throw new UserError('The file has no items in it.');
  if (rows.length > 500) throw new UserError('Please import at most 500 items at a time.');
  const yes = (v) => ['yes', 'y', 'true', '1', 'show'].includes(String(v ?? '').trim().toLowerCase());
  const prepared = rows.map((row, i) => {
    try {
      if (typeof row !== 'object' || row === null) throw new UserError('Invalid row.');
      const p = productInput({ ...row, stock: String(row.stock ?? '').trim() === '' ? 0 : row.stock, active: yes(row.show) ? '1' : '0' });
      const image = clean(row.image_url, 500);
      if (image && !/^https:\/\/\S+$/i.test(image)) throw new UserError('image_url must be a web address starting with https://');
      return { ...p, image };
    } catch (err) {
      if (err instanceof UserError) throw new UserError(`Row ${i + 2} ("${clean(row?.name, 40) || 'no name'}"): ${err.message}`);
      throw err;
    }
  });
  tx(() => prepared.forEach(insertProduct)); // all items are added, or none if something is wrong
  res.json({ added: prepared.length, shown: prepared.filter((p) => p.active).length });
});

admin.put('/products/:id', upload.single('image'), (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
  if (!existing) throw new UserError('Item not found.', 404);
  const p = productInput(req.body);
  let image = existing.image;
  if (req.file) { image = saveImage(req.file); deleteImage(existing.image); }
  else if (req.body.removeImage === '1') { image = ''; deleteImage(existing.image); }
  db.prepare(`UPDATE products SET name = ?, description = ?, price_cents = ?, stock = ?, category = ?, sizes = ?, image = ?, active = ?, updated_at = ?
              WHERE id = ?`).run(p.name, p.description, p.price_cents, p.stock, p.category, p.sizes, image, p.active, Date.now(), id);
  res.json(db.prepare('SELECT * FROM products WHERE id = ?').get(id));
});

admin.delete('/products/:id', (req, res) => {
  const id = Number(req.params.id);
  const existing = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
  if (!existing) throw new UserError('Item not found.', 404);
  db.prepare('DELETE FROM products WHERE id = ?').run(id); // past orders keep their own copy of name and price
  deleteImage(existing.image);
  res.json({ ok: true });
});

// ---------- Orders ----------
function listOrders({ status, q, limit = 200 }) {
  let sql = `SELECT o.*, (SELECT SUM(qty) FROM order_items WHERE order_id = o.id) AS item_count FROM orders o WHERE 1 = 1`;
  const params = [];
  if (status) { sql += ' AND o.status = ?'; params.push(status); }
  if (q) {
    const n = Number(String(q).replace(/^#/, ''));
    sql += ' AND (o.customer_name LIKE ? OR o.phone LIKE ? OR o.email LIKE ?' + (Number.isInteger(n) ? ' OR o.id = ?' : '') + ')';
    params.push(`%${q}%`, `%${q}%`, `%${q}%`);
    if (Number.isInteger(n)) params.push(n - 1000);
  }
  sql += ' ORDER BY o.id DESC LIMIT ?';
  params.push(limit);
  return db.prepare(sql).all(...params).map((o) => ({ ...o, number: orderNumber(o), statusLabel: orders.STATUS_LABELS[o.status] }));
}

admin.get('/orders', (req, res) => {
  res.json(listOrders({ status: clean(req.query.status, 30), q: clean(req.query.q, 100) }));
});

admin.get('/orders.csv', (req, res) => {
  const rows = listOrders({ limit: 100000 });
  const cell = (v) => {
    let s = String(v ?? '');
    if (/^[=+\-@]/.test(s)) s = "'" + s; // stop spreadsheet formulas
    return `"${s.replace(/"/g, '""')}"`;
  };
  const f = (minor, cur) => (minor / minorFactor(cur)).toFixed(minorFactor(cur) === 1 ? 0 : 2);
  const lines = [['Order', 'Date', 'Customer', 'Phone', 'Email', 'Address', 'City', 'Status', 'Payment', 'Method', 'Currency', 'Subtotal', 'Delivery', 'Total']];
  for (const o of rows) {
    lines.push([o.number, new Date(o.created_at).toISOString(), o.customer_name, o.phone, o.email, o.address, o.city,
      o.statusLabel, o.payment_status, o.payment_method, o.currency, f(o.subtotal_cents, o.currency), f(o.delivery_cents, o.currency), f(o.total_cents, o.currency)]);
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="orders.csv"');
  res.send(lines.map((l) => l.map(cell).join(',')).join('\n'));
});

function adminOrderView(o) {
  return { ...o, number: orderNumber(o), statusLabel: orders.STATUS_LABELS[o.status], items: orders.getItems(o.id), events: orders.getEvents(o.id) };
}

function findOrderById(id) {
  const o = orders.getById(Number(id));
  if (!o) throw new UserError('Order not found.', 404);
  return o;
}

admin.get('/orders/:id', (req, res) => res.json(adminOrderView(findOrderById(req.params.id))));

admin.post('/orders/:id/status', (req, res) => {
  const o = findOrderById(req.params.id);
  const status = String(req.body?.status);
  const note = clean(req.body?.note, 500);
  if (note) orders.setTrackingNote(o.id, note);
  const updated = orders.setStatus(o.id, status, note);
  if (status === 'shipped') notify.orderShipped(updated, baseUrl(req));
  res.json(adminOrderView(updated));
});

admin.post('/orders/:id/note', (req, res) => {
  const o = findOrderById(req.params.id);
  orders.setTrackingNote(o.id, req.body?.note);
  res.json(adminOrderView(orders.getById(o.id)));
});

admin.post('/orders/:id/mark-paid', (req, res) => {
  const o = findOrderById(req.params.id);
  if (o.payment_method !== 'cod') throw new UserError('Card orders are marked paid automatically.');
  if (o.status === 'cancelled') throw new UserError('This order is cancelled.');
  orders.markPaid(o.id, 'cash');
  res.json(adminOrderView(orders.getById(o.id)));
});

admin.post('/orders/:id/cancel', async (req, res) => {
  const o = findOrderById(req.params.id);
  if (o.status === 'cancelled' || o.status === 'delivered') throw new UserError('This order cannot be cancelled.');
  const wantsRefund = !!req.body?.refund;
  if (wantsRefund && o.payment_status === 'paid' && o.payment_method === 'card') {
    if (payments.enabled && o.payment_ref.startsWith('pi_')) {
      try { await payments.refund(o.payment_ref); } catch (err) {
        throw new UserError(`Stripe could not refund this payment: ${err.message}`, 502);
      }
    }
    db.prepare("UPDATE orders SET payment_status = 'refunded' WHERE id = ?").run(o.id);
  }
  if (o.status === 'pending_payment' && payments.enabled && o.stripe_session_id) await payments.expireCheckout(o.stripe_session_id);
  const reason = clean(req.body?.reason, 300);
  const updated = orders.cancelOrder(o.id, `Cancelled by the shop.${reason ? ' ' + reason : ''}${wantsRefund && o.payment_status === 'paid' ? ' Payment refunded.' : ''}`);
  notify.orderCancelled(updated);
  res.json(adminOrderView(updated));
});

// ---------- Settings ----------
admin.get('/settings', (req, res) => {
  const s = getSettings();
  const out = {};
  for (const key of Object.keys(DEFAULT_SETTINGS)) out[key] = s[key];
  res.json(out);
});

admin.put('/settings', (req, res) => {
  const b = req.body || {};
  const currency = clean(b.currency, 3).toUpperCase();
  if (!isValidCurrency(currency)) throw new UserError('Currency must be a 3-letter code, for example USD, EUR, KES or NGN.');
  const deliveryFee = toMinor(b.delivery_fee || 0, currency);
  const freeOver = toMinor(b.free_delivery_over || 0, currency);
  if (!Number.isFinite(deliveryFee) || !Number.isFinite(freeOver)) throw new UserError('Please enter valid delivery amounts.');
  const card = b.card_enabled ? '1' : '0', cod = b.cod_enabled ? '1' : '0';
  if (card === '0' && cod === '0') throw new UserError('Turn on at least one way to pay.');
  const name = clean(b.shop_name, 80);
  if (!name) throw new UserError('Please enter a shop name.');
  const notifyEmail = clean(b.notify_email, 200), contactEmail = clean(b.contact_email, 200);
  for (const e of [notifyEmail, contactEmail]) {
    if (e && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new UserError(`"${e}" is not a valid email address.`);
  }
  saveSettings({
    shop_name: name,
    tagline: clean(b.tagline, 150),
    currency,
    delivery_fee: deliveryFee,
    free_delivery_over: freeOver,
    card_enabled: card,
    cod_enabled: cod,
    contact_email: contactEmail,
    contact_phone: clean(b.contact_phone, 40),
    shop_address: clean(b.shop_address, 300),
    notify_email: notifyEmail,
    about: clean(b.about, 2000),
    delivery_info: clean(b.delivery_info, 1000),
  });
  res.json({ ok: true });
});

admin.post('/password', (req, res) => {
  const row = db.prepare('SELECT * FROM admins WHERE id = ?').get(req.admin.id);
  if (!auth.verifyPassword(String(req.body?.current || ''), row.password_hash)) throw new UserError('Your current password is wrong.');
  const next = String(req.body?.next || '');
  if (next.length < 8) throw new UserError('The new password must be at least 8 characters.');
  tx(() => {
    db.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').run(auth.hashPassword(next), row.id);
    db.prepare('DELETE FROM sessions WHERE admin_id = ?').run(row.id); // log out everywhere else
  });
  auth.createSession(res, row.id, IS_PROD);
  res.json({ ok: true });
});

app.use('/api/admin', admin);

// ---------- Not found + errors ----------
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));
app.use((req, res) => res.status(404).sendFile(path.join(__dirname, 'public', '404.html')));

app.use((err, req, res, next) => {
  if (err instanceof UserError) return res.status(err.status).json({ error: err.message });
  if (err instanceof multer.MulterError) {
    return res.status(400).json({ error: err.code === 'LIMIT_FILE_SIZE' ? 'The picture is too big (5 MB max).' : 'Upload failed.' });
  }
  if (err.type === 'entity.parse.failed' || err.type === 'entity.too.large') return res.status(400).json({ error: 'Invalid request.' });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong. Please try again.' });
});

// ---------- Background job: cancel orders that were never paid ----------
async function cleanupUnpaidOrders() {
  const cutoff = Date.now() - 2 * 60 * 60 * 1000; // 2 hours
  const stale = db.prepare("SELECT * FROM orders WHERE status = 'pending_payment' AND created_at < ?").all(cutoff);
  for (const o of stale) {
    try {
      if (payments.enabled && o.stripe_session_id) {
        const session = await payments.getCheckout(o.stripe_session_id);
        if (session.payment_status === 'paid') { orders.markPaid(o.id, session.payment_intent); continue; }
        await payments.expireCheckout(o.stripe_session_id);
      }
      if (orders.getById(o.id).status === 'pending_payment') {
        orders.cancelOrder(o.id, 'Payment was not completed in time, so the order was cancelled.');
      }
    } catch (err) {
      console.error(`Cleanup of order ${o.id} failed:`, err.message);
    }
  }
}

// Online hosting: create the first seller login from ADMIN_EMAIL + ADMIN_PASSWORD,
// so you don't need a terminal. Only used while no seller account exists.
function createAdminFromEnv() {
  const email = String(process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const password = String(process.env.ADMIN_PASSWORD || '');
  if (!email || db.prepare('SELECT COUNT(*) AS n FROM admins').get().n > 0) return;
  if (password.length < 8) { console.error('ADMIN_PASSWORD must be at least 8 characters. Seller account not created.'); return; }
  db.prepare('INSERT INTO admins (email, password_hash, created_at) VALUES (?, ?, ?)').run(email, auth.hashPassword(password), Date.now());
  console.log(`Seller account created for ${email}.`);
}

if (require.main === module) {
  seedExamples();
  createAdminFromEnv();
  setInterval(cleanupUnpaidOrders, 10 * 60 * 1000).unref();
  cleanupUnpaidOrders();
  app.listen(PORT, () => {
    console.log(`\n  Shop running:  http://localhost:${PORT}`);
    console.log(`  Seller admin:  http://localhost:${PORT}/admin`);
    console.log(`  Payments:      ${payments.mode === 'demo' ? 'DEMO mode (no real money). Add Stripe keys to .env for real payments.' : 'Stripe ' + payments.mode + ' mode'}`);
    console.log(`  Emails:        ${notify.emailEnabled ? 'on' : 'off (printed here instead). Add SMTP settings to .env to send them.'}`);
    if (db.prepare('SELECT COUNT(*) AS n FROM admins').get().n === 0) {
      console.log('\n  No seller account yet. Create one with:  npm run create-admin');
    }
    console.log('');
  });
}

module.exports = app;
