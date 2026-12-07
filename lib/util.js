'use strict';

// An error whose message is safe and helpful to show to the person using the site.
class UserError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.status = status;
  }
}

// Currencies that have no cents (for example 500 UGX is stored as 500, not 50000).
const ZERO_DECIMAL = new Set(['BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'MGA', 'PYG',
  'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF']);

function minorFactor(currency) {
  return ZERO_DECIMAL.has(String(currency).toUpperCase()) ? 1 : 100;
}

// "12.50" -> 1250
function toMinor(value, currency) {
  const n = Number(value);
  if (value === '' || value === null || value === undefined || !Number.isFinite(n) || n < 0) return NaN;
  return Math.round(n * minorFactor(currency));
}

// 1250 -> "$12.50"
function formatMoney(minor, currency) {
  return new Intl.NumberFormat('en', { style: 'currency', currency }).format(minor / minorFactor(currency));
}

function isValidCurrency(code) {
  if (!/^[A-Z]{3}$/.test(code)) return false;
  try { new Intl.NumberFormat('en', { style: 'currency', currency: code }); return true; } catch { return false; }
}

// Trim text and cut it to a maximum length.
function clean(value, max) {
  return String(value ?? '').trim().slice(0, max);
}

// Order numbers start at 1001 so they look nicer than 1, 2, 3.
const orderNumber = (order) => order.id + 1000;

// Simple in-memory rate limiter: at most `max` requests per `windowMs` per visitor.
function rateLimit({ windowMs, max, message }) {
  const hits = new Map();
  setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of hits) if (entry.reset < now) hits.delete(key);
  }, windowMs).unref();
  return (req, res, next) => {
    const now = Date.now();
    let entry = hits.get(req.ip);
    if (!entry || entry.reset < now) entry = { count: 0, reset: now + windowMs };
    entry.count++;
    hits.set(req.ip, entry);
    if (entry.count > max) return res.status(429).json({ error: message || 'Too many attempts. Please wait a few minutes.' });
    next();
  };
}

module.exports = { UserError, toMinor, formatMoney, minorFactor, isValidCurrency, clean, orderNumber, rateLimit };
