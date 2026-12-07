// Card payments through Stripe Checkout.
// The buyer types their card details on Stripe's secure page, never on our site.
// Without a STRIPE_SECRET_KEY the shop runs in "demo" mode: payments are simulated.
'use strict';
const Stripe = require('stripe');

const key = process.env.STRIPE_SECRET_KEY || '';
const options = {};
// Only used by automated tests, to talk to a fake Stripe server.
if (process.env.STRIPE_MOCK_PORT) Object.assign(options, { host: 'localhost', port: Number(process.env.STRIPE_MOCK_PORT), protocol: 'http' });

const stripe = key ? Stripe(key, options) : null;
const mode = !key ? 'demo' : key.startsWith('sk_live') ? 'live' : 'test';

async function createCheckout(order, items, baseUrl) {
  const currency = order.currency.toLowerCase();
  const lineItems = items.map((i) => ({
    quantity: i.qty,
    price_data: { currency, unit_amount: i.price_cents, product_data: { name: i.name } },
  }));
  if (order.delivery_cents > 0) {
    lineItems.push({ quantity: 1, price_data: { currency, unit_amount: order.delivery_cents, product_data: { name: 'Delivery' } } });
  }
  return stripe.checkout.sessions.create({
    mode: 'payment',
    line_items: lineItems,
    customer_email: order.email || undefined,
    client_reference_id: String(order.id),
    metadata: { order_id: String(order.id) },
    success_url: `${baseUrl}/order.html?t=${order.token}&paid=1`,
    cancel_url: `${baseUrl}/order.html?t=${order.token}&cancelled=1`,
    expires_at: Math.floor(Date.now() / 1000) + 30 * 60, // the payment page expires after 30 minutes
  });
}

async function getCheckout(sessionId) {
  return stripe.checkout.sessions.retrieve(sessionId);
}

async function expireCheckout(sessionId) {
  try { await stripe.checkout.sessions.expire(sessionId); } catch { /* already finished or expired */ }
}

async function refund(paymentIntentId) {
  return stripe.refunds.create({ payment_intent: paymentIntentId });
}

function readWebhook(rawBody, signature) {
  return stripe.webhooks.constructEvent(rawBody, signature, process.env.STRIPE_WEBHOOK_SECRET || '');
}

module.exports = { enabled: !!stripe, mode, createCheckout, getCheckout, expireCheckout, refund, readWebhook };
