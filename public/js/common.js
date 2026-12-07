// Shared helpers used by every buyer page: talking to the server, the cart,
// money formatting, and drawing the header and footer.
'use strict';

const Shop = (() => {
  let info = null; // shop name, currency, etc. loaded from the server

  // ---------- Talking to the server ----------
  async function api(url, options = {}) {
    const opts = { method: 'GET', headers: {}, ...options };
    if (opts.body && !(opts.body instanceof FormData)) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(opts.body);
    }
    const res = await fetch(url, opts);
    let data = null;
    try { data = await res.json(); } catch { /* not JSON */ }
    if (!res.ok) {
      const err = new Error((data && data.error) || `Something went wrong (${res.status}).`);
      err.status = res.status;
      throw err;
    }
    return data;
  }

  // Makes text safe to put inside HTML (stops people injecting code).
  function esc(text) {
    return String(text ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // ---------- Money ----------
  const ZERO_DECIMAL = ['BIF', 'CLP', 'DJF', 'GNF', 'JPY', 'KMF', 'KRW', 'MGA', 'PYG', 'RWF', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF'];
  const factor = (cur) => (ZERO_DECIMAL.includes(cur) ? 1 : 100);
  function money(minor, currency) {
    const cur = currency || (info && info.currency) || 'USD';
    return new Intl.NumberFormat(undefined, { style: 'currency', currency: cur }).format(minor / factor(cur));
  }

  // ---------- Cart (kept in this browser) ----------
  const cart = {
    get() {
      try { return JSON.parse(localStorage.getItem('cart') || '{}'); } catch { return {}; }
    },
    save(c) { localStorage.setItem('cart', JSON.stringify(c)); updateCartBadge(); },
    add(id, qty = 1) { const c = cart.get(); c[id] = Math.min(99, (c[id] || 0) + qty); cart.save(c); },
    set(id, qty) { const c = cart.get(); if (qty > 0) c[id] = Math.min(99, qty); else delete c[id]; cart.save(c); },
    clear() { cart.save({}); },
    count() { return Object.values(cart.get()).reduce((a, b) => a + b, 0); },
  };

  // ---------- Orders this browser has placed ----------
  const myOrders = {
    get() { try { return JSON.parse(localStorage.getItem('myOrders') || '[]'); } catch { return []; } },
    add(token, number) {
      const list = myOrders.get().filter((o) => o.token !== token);
      list.unshift({ token, number, at: Date.now() });
      localStorage.setItem('myOrders', JSON.stringify(list.slice(0, 20)));
    },
  };

  // ---------- Small UI helpers ----------
  function toast(message, isError = false) {
    let el = document.getElementById('toast');
    if (!el) { el = document.createElement('div'); el.id = 'toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
    el.textContent = message;
    el.className = 'show' + (isError ? ' err' : '');
    clearTimeout(el._t);
    el._t = setTimeout(() => { el.className = ''; }, 3000);
  }

  const param = (name) => new URLSearchParams(location.search).get(name);
  const date = (ms) => new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

  function productImage(p, cls = 'thumb') {
    return p.image
      ? `<img class="${cls}" src="${esc(p.image)}" alt="${esc(p.name)}" loading="lazy">`
      : `<div class="${cls} placeholder" aria-hidden="true">🛍️</div>`;
  }

  function updateCartBadge() {
    const badge = document.getElementById('cart-count');
    if (badge) badge.textContent = cart.count();
  }

  // ---------- Header & footer ----------
  function renderChrome(active) {
    const header = document.getElementById('site-header');
    if (header) {
      const link = (href, label, key) => `<a href="${href}" class="${active === key ? 'active' : ''}">${label}</a>`;
      header.className = 'site-header';
      header.innerHTML = `<div class="inner">
        <a class="logo" href="/">${esc(info.name)}</a>
        <nav aria-label="Main">
          ${link('/', 'Shop', 'shop')}
          ${link('/track', 'Track order', 'track')}
          ${link('/cart', `Cart <span class="cart-badge" id="cart-count">0</span>`, 'cart')}
        </nav></div>`;
    }
    const footer = document.getElementById('site-footer');
    if (footer) {
      footer.className = 'site-footer';
      footer.innerHTML = `<div class="inner">
        <div><h4>${esc(info.name)}</h4><div>${esc(info.tagline)}</div></div>
        <div><h4>Contact</h4>
          ${info.contactPhone ? `<div>📞 <a href="tel:${esc(info.contactPhone)}">${esc(info.contactPhone)}</a></div>` : ''}
          ${info.contactEmail ? `<div>✉️ <a href="mailto:${esc(info.contactEmail)}">${esc(info.contactEmail)}</a></div>` : ''}
          ${info.address ? `<div>📍 ${esc(info.address)}</div>` : ''}
          ${!info.contactPhone && !info.contactEmail && !info.address ? '<div>Contact details coming soon.</div>' : ''}
        </div>
        <div><h4>Help</h4>
          <div><a href="/track">Track your order</a></div>
          <div><a href="/policies#delivery">Delivery</a> · <a href="/policies#returns">Returns</a></div>
          <div><a href="/policies#terms">Terms</a> · <a href="/policies#privacy">Privacy</a></div>
        </div>
      </div>
      <div class="inner small copyright">© ${new Date().getFullYear()} ${esc(info.name)}</div>`;
    }
    updateCartBadge();
  }

  // Every page calls this first.
  async function init(active, pageTitle) {
    try {
      info = await api('/api/shop');
    } catch {
      info = { name: 'Shop', tagline: '', currency: 'USD' };
    }
    document.title = pageTitle ? `${pageTitle} · ${info.name}` : info.name;
    renderChrome(active);
    window.addEventListener('storage', updateCartBadge); // cart changed in another tab
    return info;
  }

  return { api, esc, money, factor, cart, myOrders, toast, param, date, productImage, init, get info() { return info; } };
})();
