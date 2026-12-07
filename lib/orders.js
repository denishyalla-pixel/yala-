// Everything about orders: creating them, payment, delivery and cancelling.
'use strict';
const crypto = require('crypto');
const { db, tx, getSettings } = require('./db');
const { UserError, clean, orderNumber } = require('./util');

const STATUS_LABELS = {
  pending_payment: 'Waiting for payment',
  processing: 'Preparing your order',
  shipped: 'Out for delivery',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
};

const getById = (id) => db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
const getByToken = (token) => db.prepare('SELECT * FROM orders WHERE token = ?').get(String(token));
const getItems = (orderId) => db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id').all(orderId);
const getEvents = (orderId) => db.prepare('SELECT * FROM order_events WHERE order_id = ? ORDER BY id').all(orderId);

function addEvent(orderId, status, note) {
  db.prepare('INSERT INTO order_events (order_id, status, note, created_at) VALUES (?, ?, ?, ?)')
    .run(orderId, status, note || '', Date.now());
}

// Creates an order from the buyer's cart. Prices always come from the
// database, never from the browser, so nobody can change what they pay.
function createOrder(body) {
  const s = getSettings();
  const input = {
    name: clean(body.name, 100),
    phone: clean(body.phone, 30),
    email: clean(body.email, 200),
    address: clean(body.address, 300),
    city: clean(body.city, 100),
    notes: clean(body.notes, 500),
    method: body.paymentMethod === 'cod' ? 'cod' : 'card',
  };
  if (!input.name) throw new UserError('Please enter your name.');
  if (input.phone.replace(/\D/g, '').length < 6) throw new UserError('Please enter a valid phone number.');
  if (input.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email)) throw new UserError('Please enter a valid email address.');
  if (!input.address) throw new UserError('Please enter a delivery address.');
  if (input.method === 'cod' && s.cod_enabled !== '1') throw new UserError('Pay on delivery is not available.');
  if (input.method === 'card' && s.card_enabled !== '1') throw new UserError('Card payment is not available.');

  if (!Array.isArray(body.items) || body.items.length === 0) throw new UserError('Your cart is empty.');
  if (body.items.length > 50) throw new UserError('Too many different items in one order.');
  // The same item can be in the cart in different sizes, e.g. a shirt in M and in L.
  const wanted = new Map();
  for (const it of body.items) {
    const id = Number(it?.productId), qty = Number(it?.qty);
    const size = clean(it?.size, 20);
    if (!Number.isInteger(id) || !Number.isInteger(qty) || qty < 1 || qty > 99) throw new UserError('Your cart has an invalid item.');
    const key = `${id}|${size}`;
    wanted.set(key, { id, size, qty: (wanted.get(key)?.qty || 0) + qty });
  }

  return tx(() => {
    const findProduct = db.prepare('SELECT * FROM products WHERE id = ? AND active = 1');
    const lines = [];
    const perProduct = new Map(); // total quantity of each item, all sizes together
    let subtotal = 0;
    for (const { id, size, qty } of wanted.values()) {
      const p = findProduct.get(id);
      if (!p) throw new UserError('An item in your cart is no longer available. Please check your cart.');
      const sizes = p.sizes ? p.sizes.split(',') : [];
      if (sizes.length && !sizes.includes(size)) throw new UserError(`Please choose a size for "${p.name}".`);
      lines.push({ p, qty, size: sizes.length ? size : '' });
      perProduct.set(p.id, { p, qty: (perProduct.get(p.id)?.qty || 0) + qty });
      subtotal += p.price_cents * qty;
    }
    for (const { p, qty } of perProduct.values()) {
      if (p.stock < qty) {
        throw new UserError(p.stock === 0 ? `Sorry, "${p.name}" is sold out.` : `Only ${p.stock} of "${p.name}" left. Please lower the amount.`);
      }
    }
    const fee = Number(s.delivery_fee) || 0;
    const freeOver = Number(s.free_delivery_over) || 0;
    const delivery = freeOver > 0 && subtotal >= freeOver ? 0 : fee;
    const status = input.method === 'card' ? 'pending_payment' : 'processing';
    const token = crypto.randomBytes(24).toString('base64url'); // secret link for the buyer

    const result = db.prepare(`INSERT INTO orders
      (token, customer_name, phone, email, address, city, notes, payment_method, status, currency,
       subtotal_cents, delivery_cents, total_cents, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      token, input.name, input.phone, input.email, input.address, input.city, input.notes, input.method,
      status, s.currency, subtotal, delivery, subtotal + delivery, Date.now());
    const orderId = Number(result.lastInsertRowid);

    const addItem = db.prepare('INSERT INTO order_items (order_id, product_id, name, size, price_cents, qty) VALUES (?, ?, ?, ?, ?, ?)');
    const takeStock = db.prepare('UPDATE products SET stock = stock - ? WHERE id = ?');
    for (const { p, qty, size } of lines) {
      addItem.run(orderId, p.id, p.name, size, p.price_cents, qty);
      takeStock.run(qty, p.id); // hold the stock for this buyer
    }
    addEvent(orderId, status, input.method === 'card' ? 'Order created. Waiting for payment.' : 'Order placed. You will pay on delivery.');
    return getById(orderId);
  });
}

// Marks an order as paid. Returns true only the first time (so emails aren't sent twice).
function markPaid(orderId, paymentRef) {
  return tx(() => {
    const o = getById(orderId);
    if (!o || o.payment_status === 'paid' || o.payment_status === 'refunded') return false;
    let newStatus = o.status;
    if (o.status === 'pending_payment') newStatus = 'processing';
    if (o.status === 'cancelled') {
      // Rare: payment arrived after the order timed out. Re-open it and hold the stock again.
      newStatus = 'processing';
      const takeStock = db.prepare('UPDATE products SET stock = stock - ? WHERE id = ?');
      for (const it of getItems(orderId)) if (it.product_id) takeStock.run(it.qty, it.product_id);
      addEvent(orderId, newStatus, 'Payment arrived after the order was cancelled, so the order was re-opened.');
    }
    db.prepare(`UPDATE orders SET payment_status = 'paid', paid_at = ?, payment_ref = ?, status = ?, cancelled_at = NULL WHERE id = ?`)
      .run(Date.now(), String(paymentRef || ''), newStatus, orderId);
    addEvent(orderId, newStatus, 'Payment received.');
    return true;
  });
}

// Cancels an order and puts the items back in stock.
function cancelOrder(orderId, note) {
  return tx(() => {
    const o = getById(orderId);
    if (!o) throw new UserError('Order not found.', 404);
    if (o.status === 'cancelled') throw new UserError('This order is already cancelled.');
    if (o.status === 'delivered') throw new UserError('A delivered order cannot be cancelled.');
    const putBack = db.prepare('UPDATE products SET stock = stock + ? WHERE id = ?');
    for (const it of getItems(orderId)) if (it.product_id) putBack.run(it.qty, it.product_id);
    db.prepare("UPDATE orders SET status = 'cancelled', cancelled_at = ? WHERE id = ?").run(Date.now(), orderId);
    addEvent(orderId, 'cancelled', note || 'Order cancelled.');
    return getById(orderId);
  });
}

// Seller moves the order forward: processing -> shipped -> delivered.
function setStatus(orderId, newStatus, note) {
  const allowed = { processing: ['shipped', 'delivered'], shipped: ['delivered'] };
  return tx(() => {
    const o = getById(orderId);
    if (!o) throw new UserError('Order not found.', 404);
    if (!(allowed[o.status] || []).includes(newStatus)) {
      throw new UserError(`Can't change an order from "${STATUS_LABELS[o.status]}" to "${STATUS_LABELS[newStatus] || newStatus}".`);
    }
    if (newStatus === 'shipped') {
      db.prepare("UPDATE orders SET status = 'shipped', shipped_at = ? WHERE id = ?").run(Date.now(), orderId);
      addEvent(orderId, 'shipped', note || 'Your order is on its way.');
    } else {
      db.prepare("UPDATE orders SET status = 'delivered', delivered_at = ?, delivered_by = 'seller' WHERE id = ?").run(Date.now(), orderId);
      addEvent(orderId, 'delivered', note || 'Marked as delivered by the shop.');
    }
    return getById(orderId);
  });
}

// Buyer clicks "I received my order".
function confirmDelivery(orderId) {
  return tx(() => {
    const o = getById(orderId);
    if (!canBuyerConfirm(o)) throw new UserError('This order cannot be confirmed as delivered right now.');
    db.prepare("UPDATE orders SET status = 'delivered', delivered_at = ?, delivered_by = 'buyer' WHERE id = ?").run(Date.now(), orderId);
    addEvent(orderId, 'delivered', 'The buyer confirmed they received the order.');
    return getById(orderId);
  });
}

function canBuyerConfirm(o) {
  return !!o && (o.status === 'processing' || o.status === 'shipped');
}

function setTrackingNote(orderId, note) {
  db.prepare('UPDATE orders SET tracking_note = ? WHERE id = ?').run(clean(note, 500), orderId);
}

// What the buyer is allowed to see about their order.
function publicView(o) {
  return {
    number: orderNumber(o),
    status: o.status,
    statusLabel: STATUS_LABELS[o.status],
    paymentStatus: o.payment_status,
    paymentMethod: o.payment_method,
    currency: o.currency,
    subtotal: o.subtotal_cents,
    delivery: o.delivery_cents,
    total: o.total_cents,
    name: o.customer_name,
    phone: o.phone,
    email: o.email,
    address: o.address,
    city: o.city,
    notes: o.notes,
    trackingNote: o.tracking_note,
    createdAt: o.created_at,
    paidAt: o.paid_at,
    shippedAt: o.shipped_at,
    deliveredAt: o.delivered_at,
    items: getItems(o.id).map((i) => ({ name: i.name, size: i.size, price: i.price_cents, qty: i.qty })),
    events: getEvents(o.id).map((e) => ({ status: e.status, note: e.note, at: e.created_at })),
    canPay: o.status === 'pending_payment',
    canCancel: o.status === 'pending_payment',
    canConfirm: canBuyerConfirm(o),
  };
}

module.exports = {
  STATUS_LABELS, getById, getByToken, getItems, getEvents, createOrder, markPaid, cancelOrder,
  setStatus, confirmDelivery, setTrackingNote, publicView,
};
