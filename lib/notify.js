// Emails to the buyer and the seller. If email isn't set up (no SMTP_HOST),
// the messages are printed in the server window instead.
'use strict';
const { getSettings, db } = require('./db');
const { formatMoney, orderNumber } = require('./util');
const { getItems } = require('./orders');

let transporter = null;
if (process.env.SMTP_HOST) {
  const nodemailer = require('nodemailer');
  const port = Number(process.env.SMTP_PORT) || 587;
  transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure: port === 465,
    auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
  });
}

async function send(to, subject, text) {
  if (!to) return;
  if (!transporter) {
    console.log(`[email not sent - email is not set up] To: ${to} | ${subject}`);
    return;
  }
  try {
    await transporter.sendMail({ from: process.env.MAIL_FROM || process.env.SMTP_USER, to, subject, text });
  } catch (err) {
    console.error('Email failed:', err.message);
  }
}

function sellerEmail(s) {
  if (s.notify_email) return s.notify_email;
  if (s.contact_email) return s.contact_email;
  return db.prepare('SELECT email FROM admins ORDER BY id LIMIT 1').get()?.email;
}

function summary(order) {
  const lines = getItems(order.id).map((i) => `  ${i.qty} x ${i.name}${i.size ? ` (size ${i.size})` : ''}  ${formatMoney(i.price_cents * i.qty, order.currency)}`);
  return [
    ...lines,
    `  Delivery: ${formatMoney(order.delivery_cents, order.currency)}`,
    `  Total:    ${formatMoney(order.total_cents, order.currency)}`,
    '',
    `Deliver to: ${order.customer_name}, ${order.phone}`,
    `${order.address}${order.city ? ', ' + order.city : ''}`,
  ].join('\n');
}

// Called once an order is confirmed (paid by card, or placed as pay-on-delivery).
function orderConfirmed(order, baseUrl) {
  const s = getSettings();
  const n = orderNumber(order);
  const link = `${baseUrl}/order.html?t=${order.token}`;
  const payNote = order.payment_method === 'cod' ? 'You will pay when your order is delivered.' : 'Your payment was received.';
  send(order.email, `${s.shop_name}: order #${n} confirmed`,
    `Hi ${order.customer_name},\n\nThank you for your order! ${payNote}\n\n${summary(order)}\n\n` +
    `Follow your order and confirm delivery here:\n${link}\n\n${s.shop_name}`);
  send(sellerEmail(s), `New order #${n} (${formatMoney(order.total_cents, order.currency)})`,
    `You have a new order.\nPayment: ${order.payment_method === 'cod' ? 'pay on delivery' : 'paid by card'}\n\n${summary(order)}\n\n` +
    `${order.notes ? 'Buyer note: ' + order.notes + '\n\n' : ''}Manage it here: ${baseUrl}/admin/#orders/${order.id}`);
}

function orderShipped(order, baseUrl) {
  const s = getSettings();
  send(order.email, `${s.shop_name}: order #${orderNumber(order)} is on its way`,
    `Hi ${order.customer_name},\n\nYour order is out for delivery.` +
    `${order.tracking_note ? '\n\n' + order.tracking_note : ''}\n\n` +
    `When you receive it, please confirm here:\n${baseUrl}/order.html?t=${order.token}\n\n${s.shop_name}`);
}

function orderDelivered(order, baseUrl) {
  const s = getSettings();
  send(sellerEmail(s), `Order #${orderNumber(order)} confirmed delivered by the buyer`,
    `${order.customer_name} confirmed they received order #${orderNumber(order)}.\n\n${baseUrl}/admin/#orders/${order.id}`);
}

function orderCancelled(order) {
  const s = getSettings();
  if (order.payment_status === 'unpaid' && order.payment_method === 'card') return; // never paid, nothing to tell
  send(order.email, `${s.shop_name}: order #${orderNumber(order)} cancelled`,
    `Hi ${order.customer_name},\n\nYour order #${orderNumber(order)} has been cancelled.` +
    `${order.payment_status === 'refunded' ? ' Your payment has been refunded; it can take 5–10 days to reach your account.' : ''}` +
    `\n\nQuestions? Contact us${s.contact_phone ? ' at ' + s.contact_phone : ''}${s.contact_email ? ' or ' + s.contact_email : ''}.\n\n${s.shop_name}`);
}

module.exports = { emailEnabled: !!transporter, orderConfirmed, orderShipped, orderDelivered, orderCancelled };
