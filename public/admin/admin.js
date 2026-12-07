// Seller admin panel: dashboard, orders, items and settings.
// The part after # in the address decides which screen shows, e.g. #orders/5
'use strict';
(async () => {
  const { esc, toast, date } = Shop;
  const view = document.getElementById('view');

  // Same as Shop.api, but sends you to the login page if you are logged out.
  async function api(url, options) {
    try {
      return await Shop.api(url, options);
    } catch (err) {
      if (err.status === 401) { location.href = '/admin/login.html' + location.hash; }
      throw err;
    }
  }

  let me;
  try { me = await api('/api/admin/me'); } catch { return; }
  let info = await Shop.init('', 'Seller');
  const money = (minor, cur) => Shop.money(minor, cur || info.currency);
  const toDecimal = (minor) => String(minor / Shop.factor(info.currency));

  document.getElementById('who').textContent = `Logged in as ${me.email}`;
  document.getElementById('shop-link').textContent = `${info.name} ↗`;
  document.getElementById('logout').addEventListener('click', async (e) => {
    e.preventDefault();
    await Shop.api('/api/admin/logout', { method: 'POST' }).catch(() => {});
    location.href = '/admin/login.html';
  });

  const STATUS = {
    pending_payment: 'Waiting for payment', processing: 'To send', shipped: 'Out for delivery',
    delivered: 'Delivered', cancelled: 'Cancelled',
  };
  const PAY = { paid: 'Paid', unpaid: 'Not paid', refunded: 'Refunded' };
  const statusPill = (s) => `<span class="status-pill s-${s}">${STATUS[s]}</span>`;
  const payPill = (o) => `<span class="status-pill p-${o.payment_status}">${PAY[o.payment_status]}${o.payment_method === 'cod' ? ' · on delivery' : ''}</span>`;

  // ---------- Router ----------
  async function route() {
    const [tab, sub] = (location.hash.slice(1).split('?')[0] || 'dashboard').split('/');
    document.querySelectorAll('.admin-side .tab[data-tab]').forEach((a) => a.classList.toggle('active', a.dataset.tab === tab));
    window.scrollTo(0, 0);
    try {
      if (tab === 'orders' && sub) await orderDetail(sub);
      else if (tab === 'orders') await ordersList();
      else if (tab === 'products' && sub) await productForm(sub);
      else if (tab === 'products') await productsList();
      else if (tab === 'settings') await settingsPage();
      else await dashboard();
    } catch (err) {
      view.innerHTML = `<div class="banner err">${esc(err.message)}</div>`;
    }
  }
  window.addEventListener('hashchange', route);

  // Clicking a table row opens it.
  view.addEventListener('click', (e) => {
    const row = e.target.closest('tr[data-href]');
    if (row && !e.target.closest('a, button')) location.hash = row.dataset.href;
  });

  function ordersTable(list) {
    if (!list.length) return '<p class="muted">No orders here yet.</p>';
    return `<div class="table-wrap"><table class="list">
      <tr><th>Order</th><th>Date</th><th>Customer</th><th class="num">Items</th><th class="num">Total</th><th>Payment</th><th>Status</th></tr>
      ${list.map((o) => `<tr class="clickable" data-href="orders/${o.id}">
        <td><a href="#orders/${o.id}"><b>#${o.number}</b></a></td>
        <td class="small">${date(o.created_at)}</td>
        <td>${esc(o.customer_name)}<div class="small muted">${esc(o.phone)}</div></td>
        <td class="num">${o.item_count}</td>
        <td class="num">${money(o.total_cents, o.currency)}</td>
        <td>${payPill(o)}</td>
        <td>${statusPill(o.status)}</td>
      </tr>`).join('')}
    </table></div>`;
  }

  // ======================================================================
  // DASHBOARD
  // ======================================================================
  async function dashboard() {
    const s = await api('/api/admin/stats');
    const stat = (n, label, href) => `<a class="stat" href="${href}"><div class="n">${n}</div><div class="l">${label}</div></a>`;
    view.innerHTML = `
      <h1>Dashboard</h1>
      ${me.paymentMode === 'demo' ? `<div class="banner warn">🧪 <b>Card payments are in demo mode</b>: no real money is taken.
        To accept real payments, add your Stripe keys (see README, "Taking real payments").</div>` : ''}
      ${me.paymentMode === 'test' ? '<div class="banner info">Stripe is in <b>test mode</b>. Use Stripe test cards only. Switch to live keys when you are ready to sell.</div>' : ''}
      ${!me.emailEnabled ? '<div class="banner info">📧 Emails are off, so buyers won\'t get email receipts. See README, "Sending emails".</div>' : ''}
      ${!info.contactPhone && !info.contactEmail ? '<div class="banner info">Add your phone or email in <a href="#settings">Settings</a> so buyers can contact you.</div>' : ''}

      <div class="stats">
        ${stat(s.toSend, '📦 Orders to send', '#orders?processing')}
        ${stat(s.outForDelivery, '🚚 Out for delivery', '#orders?shipped')}
        ${stat(s.waitingPayment, '⏳ Waiting for payment', '#orders?pending_payment')}
        ${stat(s.ordersToday, '🛒 Orders today', '#orders')}
        ${stat(money(s.revenue30), '💰 Paid, last 30 days', '#orders')}
        ${stat(money(s.revenueAll), '💰 Paid, all time', '#orders')}
      </div>
      ${s.unpaidDelivered ? `<div class="banner warn">${s.unpaidDelivered} delivered pay-on-delivery order(s) are not marked as paid yet.</div>` : ''}

      <div class="detail-grid">
        <section class="panel">
          <h2>Recent orders</h2>
          ${ordersTable(s.recent)}
        </section>
        <section class="panel">
          <h2>Low stock</h2>
          ${s.lowStock.length ? `<table class="list">${s.lowStock.map((p) => `
            <tr class="clickable" data-href="products/${p.id}"><td>${esc(p.name)}</td>
            <td class="num">${p.stock === 0 ? '<span class="tag soldout">Sold out</span>' : `<span class="tag low">${p.stock} left</span>`}</td></tr>`).join('')}
            </table>` : '<p class="muted">All items have enough stock.</p>'}
          <p><a class="btn" href="#products/new">+ Post a new item</a></p>
        </section>
      </div>`;
  }

  // ======================================================================
  // ORDERS
  // ======================================================================
  async function ordersList() {
    // A filter can be given after "?" in the hash, e.g. #orders?processing
    const preset = (location.hash.split('?')[1] || '');
    let status = STATUS[preset] ? preset : '';
    view.innerHTML = `
      <div class="actions-bar"><h1 class="grow">Orders</h1><a class="btn secondary small" href="/api/admin/orders.csv">⬇ Download all (CSV)</a></div>
      <div class="filters">
        <button class="btn secondary small" data-status="">All</button>
        ${Object.entries(STATUS).map(([k, v]) => `<button class="btn secondary small" data-status="${k}">${v}</button>`).join('')}
      </div>
      <input type="search" id="q" placeholder="Search by name, phone, email or order number">
      <br><br>
      <div class="panel" id="list">Loading…</div>`;

    const load = async () => {
      document.querySelectorAll('.filters button').forEach((b) => b.classList.toggle('active', b.dataset.status === status));
      const params = new URLSearchParams({ status, q: document.getElementById('q').value });
      document.getElementById('list').innerHTML = ordersTable(await api('/api/admin/orders?' + params));
    };
    view.querySelector('.filters').addEventListener('click', (e) => {
      const b = e.target.closest('button');
      if (b) { status = b.dataset.status; load(); }
    });
    let t;
    document.getElementById('q').addEventListener('input', () => { clearTimeout(t); t = setTimeout(load, 250); });
    await load();
  }

  async function orderDetail(id) {
    const o = await api('/api/admin/orders/' + encodeURIComponent(id));
    const cur = o.currency;
    const open = o.status !== 'cancelled' && o.status !== 'delivered';

    view.innerHTML = `
      <p class="no-print"><a href="#orders">← All orders</a></p>
      <div class="actions-bar"><h1 class="grow">Order #${o.number}</h1>${statusPill(o.status)} ${payPill(o)}</div>
      <p class="muted small">Placed ${date(o.created_at)}</p>

      <section class="panel no-print">
        <h2>What to do next</h2>
        ${o.status === 'pending_payment' ? `<p>⏳ Waiting for the buyer to pay by card. Don't send anything yet.
          Unpaid orders are cancelled automatically after 2 hours and the items go back in stock.</p>` : ''}
        ${o.status === 'processing' ? `<p>📦 ${o.payment_method === 'cod' ? 'Pay on delivery: collect ' + money(o.total_cents, cur) + ' when you deliver.' : 'Paid. Pack the items and send them out.'}</p>` : ''}
        ${o.status === 'shipped' ? '<p>🚚 On its way. The buyer will confirm when they receive it, or you can mark it delivered.</p>' : ''}
        ${o.status === 'delivered' ? `<p>✅ Delivered ${date(o.delivered_at)}${o.delivered_by === 'buyer' ? ' (confirmed by the buyer)' : ' (marked by you)'}.</p>` : ''}
        ${o.status === 'cancelled' ? `<p>This order was cancelled ${date(o.cancelled_at)}.</p>` : ''}

        ${o.status === 'processing' || o.status === 'shipped' ? `
          <label for="note">Delivery note for the buyer <span class="hint">(shown on their order page and in the email, e.g. rider's name and phone, expected time)</span></label>
          <textarea id="note" rows="2" maxlength="500">${esc(o.tracking_note)}</textarea>
          <div class="actions-bar">
            ${o.status === 'processing' ? '<button class="btn" data-act="ship">🚚 Mark as sent for delivery</button>' : ''}
            <button class="btn success" data-act="deliver">✓ Mark as delivered</button>
            <button class="btn secondary" data-act="note">Save note only</button>
          </div>` : ''}

        ${o.payment_method === 'cod' && o.payment_status === 'unpaid' && o.status !== 'cancelled' && o.status !== 'pending_payment'
          ? '<p><button class="btn secondary" data-act="paid">💵 Mark payment received</button></p>' : ''}

        ${open ? `
          <details>
            <summary>Cancel this order</summary>
            <label for="reason">Reason (shown to the buyer)</label>
            <input id="reason" maxlength="300" placeholder="e.g. Out of stock">
            ${o.payment_status === 'paid' && o.payment_method === 'card' ? `
              <label class="inline"><input type="checkbox" id="refund" checked> Refund ${money(o.total_cents, cur)} to the buyer's card</label>` : ''}
            <p><button class="btn danger" data-act="cancel">Cancel order</button></p>
            <p class="small muted">Cancelled items go back into stock.</p>
          </details>` : ''}
        <p><button class="btn secondary small" data-act="print">🖨 Print packing slip</button></p>
      </section>

      <div class="detail-grid">
        <section class="panel">
          <h2>Deliver to</h2>
          <p><b>${esc(o.customer_name)}</b><br>
            📞 <a href="tel:${esc(o.phone)}">${esc(o.phone)}</a>
            ${o.email ? `<br>✉️ <a href="mailto:${esc(o.email)}">${esc(o.email)}</a>` : ''}</p>
          <p class="pre">${esc(o.address)}${o.city ? '\n' + esc(o.city) : ''}</p>
          ${o.notes ? `<div class="banner info"><b>Buyer's note:</b> ${esc(o.notes)}</div>` : ''}
        </section>
        <section class="panel">
          <h2>Items</h2>
          <table class="list">
            ${o.items.map((i) => `<tr><td>${i.qty} × ${esc(i.name)}${i.size ? ` <b>(size ${esc(i.size)})</b>` : ""}</td><td class="num">${money(i.price_cents * i.qty, cur)}</td></tr>`).join('')}
          </table>
          <table class="totals">
            <tr><td>Items</td><td>${money(o.subtotal_cents, cur)}</td></tr>
            <tr><td>Delivery</td><td>${money(o.delivery_cents, cur)}</td></tr>
            <tr class="grand"><td>Total</td><td>${money(o.total_cents, cur)}</td></tr>
          </table>
          <p class="small muted">Payment: ${o.payment_method === 'cod' ? 'pay on delivery' : 'card'}${o.payment_ref ? ` · ref ${esc(o.payment_ref)}` : ''}</p>
        </section>
      </div>

      <section class="panel no-print">
        <h2>History</h2>
        <ul class="timeline">${o.events.slice().reverse().map((e) => `<li><b>${esc(e.note)}</b><br><span class="small muted">${date(e.created_at)}</span></li>`).join('')}</ul>
      </section>`;

    view.querySelectorAll('[data-act]').forEach((btn) => btn.addEventListener('click', async () => {
      const act = btn.dataset.act;
      const note = document.getElementById('note')?.value || '';
      const base = `/api/admin/orders/${o.id}`;
      try {
        if (act === 'print') return window.print();
        btn.disabled = true;
        if (act === 'ship') await api(base + '/status', { method: 'POST', body: { status: 'shipped', note } });
        if (act === 'deliver') {
          if (!confirm('Mark this order as delivered?')) { btn.disabled = false; return; }
          await api(base + '/status', { method: 'POST', body: { status: 'delivered', note } });
        }
        if (act === 'note') await api(base + '/note', { method: 'POST', body: { note } });
        if (act === 'paid') await api(base + '/mark-paid', { method: 'POST' });
        if (act === 'cancel') {
          if (!confirm('Cancel this order? This cannot be undone.')) { btn.disabled = false; return; }
          await api(base + '/cancel', { method: 'POST', body: { reason: document.getElementById('reason').value, refund: !!document.getElementById('refund')?.checked } });
        }
        toast('Saved ✓');
        await orderDetail(id);
      } catch (err) {
        toast(err.message, true);
        btn.disabled = false;
      }
    }));
  }

  // ======================================================================
  // ITEMS (PRODUCTS)
  // ======================================================================
  // ---------- Reading spreadsheet (CSV) files ----------
  // Spreadsheet apps save "CSV" in different ways, so this accepts all the common ones:
  // commas, semicolons or tabs between columns; UTF-8 or UTF-16 text; a title row above
  // the column names; and files where Excel squeezed every row into one cell.

  // Reads a CSV or Excel file into a table (rows of cells).
  async function readSpreadsheet(file) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const isExcel = (bytes[0] === 0x50 && bytes[1] === 0x4b) || (bytes[0] === 0xd0 && bytes[1] === 0xcf);
    if (isExcel) {
      // Excel workbooks are read by the server.
      const form = new FormData();
      form.set('file', file);
      return (await api('/api/admin/products/read-sheet', { method: 'POST', body: form })).table;
    }
    let text;
    if (bytes[0] === 0xff && bytes[1] === 0xfe) text = new TextDecoder('utf-16le').decode(bytes);
    else if (bytes[0] === 0xfe && bytes[1] === 0xff) text = new TextDecoder('utf-16be').decode(bytes);
    else if (bytes.slice(0, 200).filter((b) => b === 0).length > 20) text = new TextDecoder('utf-16le').decode(bytes);
    else {
      text = new TextDecoder('utf-8').decode(bytes);
      if (text.includes('�')) text = new TextDecoder('windows-1252').decode(bytes); // older Excel encoding
    }
    text = text.replace(/^﻿/, '');
    const firstLine = text.split(/\r?\n/).find((l) => l.trim()) || '';
    return splitCSV(text, detectSeparator(firstLine));
  }

  // Repairs text that was garbled by opening a UTF-8 file as another encoding, e.g. "piquÃ©" -> "piqué".
  function fixGarbled(s) {
    if (!/[ÃÂâ][\u0080-ÿ]/.test(s)) return s;
    try {
      const bytes = Uint8Array.from([...s].map((ch) => {
        const code = ch.charCodeAt(0);
        if (code > 255) throw new Error('not garbled');
        return code;
      }));
      const fixed = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      return fixed;
    } catch { return s; }
  }

  // Picks the character that separates columns, by counting them in the first line.
  function detectSeparator(line) {
    const count = (ch) => line.split(ch).length - 1;
    return ['\t', ';', ','].reduce((best, ch) => (count(ch) > count(best) ? ch : best), ',');
  }

  // Splits CSV text into a table (rows of cells). Handles "quoted, text" and "" inside quotes.
  function splitCSV(text, sep) {
    const table = [];
    let row = [], field = '', quoted = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (quoted) {
        if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
        else if (ch === '"') quoted = false;
        else field += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === sep) { row.push(field); field = ''; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && text[i + 1] === '\n') i++;
        row.push(field); table.push(row); row = []; field = '';
      } else field += ch;
    }
    if (field || row.length) { row.push(field); table.push(row); }
    return table.filter((r) => r.some((c) => c.trim() !== ''));
  }

  // Understands different names for the same column, e.g. "Item Name" or "Qty".
  function columnName(header) {
    const h = header.replace(/﻿/g, '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    if (['name', 'item', 'items', 'item_name', 'product', 'product_name', 'title'].includes(h)) return 'name';
    if (h.includes('price') || h === 'cost' || h === 'amount') return 'price';
    if (['stock', 'quantity', 'qty', 'in_stock', 'how_many', 'count'].includes(h)) return 'stock';
    if (['category', 'type', 'group'].includes(h)) return 'category';
    if (['sizes', 'size'].includes(h)) return 'sizes';
    if (['description', 'details', 'desc', 'about'].includes(h)) return 'description';
    if (['image_url', 'image', 'photo', 'picture', 'image_link', 'photo_url'].includes(h)) return 'image_url';
    if (['show', 'visible', 'active', 'publish', 'published', 'show_in_shop'].includes(h)) return 'show';
    return h;
  }

  // "KSh 2,500" -> "2500", "45,50" -> "45.50", "$1,234.5" -> "1234.5"
  function cleanNumber(value) {
    let v = String(value || '').replace(/[^\d.,-]/g, '');
    if (v.includes('.') && v.includes(',')) v = v.replace(/,/g, '');
    else if (/^\d{1,3}(,\d{3})+$/.test(v)) v = v.replace(/,/g, '');
    else v = v.replace(',', '.');
    return v;
  }

  // Turns a table of cells into items like { name: 'Denim Jacket', price: '45', ... }.
  function tableToItems(table) {
    let rows = table.map((r) => r.map((c) => fixGarbled(String(c ?? '')))).filter((r) => r.some((c) => c.trim() !== ''));

    // Every row squeezed into one cell (opened in Excel with the wrong separator, then saved): split again.
    if (rows.length && rows.every((r) => r.filter((c) => c.trim()).length <= 1) && rows.some((r) => /[,;\t]/.test(r.join('')))) {
      const inner = rows.map((r) => r.find((c) => c.trim()) || '').join('\n');
      rows = splitCSV(inner, detectSeparator(inner.split('\n')[0]));
    }

    // The column names may not be on the first row (e.g. a title row above them).
    const headerAt = rows.findIndex((r) => {
      const names = r.map(columnName);
      return names.includes('name') && names.includes('price');
    });
    if (headerAt === -1) {
      const first = (rows[0] || []).filter((c) => c.trim()).join(' | ').slice(0, 150);
      throw new Error(`Couldn't find the "name" and "price" columns. ` +
        (first ? `The first row of your file says: "${first}". ` : 'The file looks empty. ') +
        'The first row should be: name, price, stock, category, sizes, description, image_url, show.');
    }
    const headers = rows[headerAt].map(columnName);
    return rows.slice(headerAt + 1)
      .map((r) => Object.fromEntries(headers.map((h, i) => [h, (r[i] || '').trim()])))
      .filter((r) => r.name || r.price) // skip empty lines
      .map((r) => ({ ...r, price: cleanNumber(r.price), stock: cleanNumber(r.stock).replace(/\..*/, '') }));
  }

  async function productsList() {
    const list = await api('/api/admin/products');
    view.innerHTML = `
      <div class="actions-bar"><h1 class="grow">Items</h1><a class="btn" href="#products/new">+ Post a new item</a></div>

      <details class="panel" id="import-box" ${list.length === 0 ? 'open' : ''}>
        <summary><b>⬆ Add many items at once from a spreadsheet</b></summary>
        <ol>
          <li><a href="/admin/clothing-items.csv" download>Download the clothing list</a> (shoes, jackets, shirts, jeans, dresses…)
            or the <a href="/admin/items-template.csv" download>empty template</a>.</li>
          <li>Open it in Excel, Google Sheets or WPS. Change the <b>price</b> and <b>stock</b> to yours, delete rows you don't sell, add your own.</li>
          <li>Set <b>show</b> to <code>yes</code> for items ready to sell. Items with <code>no</code> are added hidden, so you can add photos first.</li>
          <li>Save it (Excel <b>.xlsx</b> or <b>.csv</b> both work), then choose the file here:</li>
        </ol>
        <input type="file" id="csv" accept=".csv,.xlsx,.xls,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet">
        <div id="import-msg" class="hidden" role="status"></div>
      </details>

      <div class="panel">
        ${list.length ? `<div class="table-wrap"><table class="list">
          <tr><th></th><th>Item</th><th class="num">Price</th><th class="num">In stock</th><th class="num">Sold</th><th></th></tr>
          ${list.map((p) => `<tr class="clickable" data-href="products/${p.id}">
            <td>${p.image ? `<img class="mini-thumb" src="${esc(p.image)}" alt="">` : '<div class="mini-thumb"></div>'}</td>
            <td><b>${esc(p.name)}</b> ${p.active ? '' : '<span class="tag">Hidden</span>'}
              ${p.category || p.sizes ? `<div class="small muted">${esc(p.category)}${p.category && p.sizes ? ' · ' : ''}${p.sizes ? 'Sizes: ' + esc(p.sizes.split(',').join(', ')) : ''}</div>` : ''}</td>
            <td class="num">${money(p.price_cents)}</td>
            <td class="num">${p.stock === 0 ? '<span class="tag soldout">0</span>' : p.stock <= 3 ? `<span class="tag low">${p.stock}</span>` : p.stock}</td>
            <td class="num">${p.sold}</td>
            <td><a class="btn secondary small" href="#products/${p.id}">Edit</a></td>
          </tr>`).join('')}
        </table></div>` : '<p class="muted">No items yet. Post your first item, or add many at once from a spreadsheet above.</p>'}
      </div>`;

    document.getElementById('csv').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      const msg = document.getElementById('import-msg');
      const show = (cls, text) => { msg.className = 'banner ' + cls; msg.textContent = text; };
      if (!file) return;
      try {
        const rows = tableToItems(await readSpreadsheet(file));
        if (!rows.length) throw new Error('The column names were found, but there are no items under them.');
        const shown = (r) => ['yes', 'y', 'true', '1', 'show'].includes(String(r.show || '').toLowerCase());
        const hidden = rows.filter((r) => !shown(r)).length;
        const soldOut = rows.filter((r) => shown(r) && !(Number(r.stock) > 0)).length;
        if (!confirm(`Add ${rows.length} items to your shop?` +
          (hidden ? `\n\n${hidden} of them will be hidden until you set "show" to yes or tick "Show this item".` : '') +
          (soldOut ? `\n\n⚠️ ${soldOut} items are set to show but have 0 in stock, so buyers will see them as "Sold out". ` +
            'Press Cancel to fix the stock in your file first, or OK to add them anyway and set the stock later.' : ''))) {
          e.target.value = '';
          return;
        }
        show('info', 'Adding items…');
        const result = await api('/api/admin/products/import', { method: 'POST', body: { rows } });
        toast(`${result.added} items added ✓`);
        await productsList();
        const m = document.getElementById('import-msg');
        m.className = 'banner ok';
        m.textContent = `✅ ${result.added} items added (${result.shown} visible to buyers, ${result.added - result.shown} hidden). ` +
          'Click an item to add a photo, check it, and tick "Show this item in the shop".';
        document.getElementById('import-box').open = true;
      } catch (err) {
        show('err', err.message + ' Nothing was added. Fix the file and try again.');
        e.target.value = '';
      }
    });
  }

  async function productForm(id) {
    const isNew = id === 'new';
    const p = isNew ? { name: '', description: '', price_cents: '', stock: 1, category: '', sizes: '', image: '', active: 1 }
      : await api('/api/admin/products/' + encodeURIComponent(id));
    const categories = [...new Set((await api('/api/admin/products')).map((x) => x.category).filter(Boolean))];

    view.innerHTML = `
      <p><a href="#products">← All items</a></p>
      <h1>${isNew ? 'Post a new item' : 'Edit item'}</h1>
      <form class="panel" id="pform">
        <label for="name">Item name *</label>
        <input id="name" name="name" required maxlength="120" value="${esc(p.name)}">
        <div class="row">
          <div><label for="price">Price (${esc(info.currency)}) *</label>
            <input id="price" name="price" type="number" min="0" step="any" required value="${p.price_cents === '' ? '' : toDecimal(p.price_cents)}"></div>
          <div><label for="stock">How many in stock *</label>
            <input id="stock" name="stock" type="number" min="0" step="1" required value="${p.stock}"></div>
        </div>
        <label for="category">Category <span class="hint">(optional, e.g. Shoes, Phones, Kitchen)</span></label>
        <input id="category" name="category" list="cats" maxlength="50" value="${esc(p.category)}">
        <datalist id="cats">${categories.map((c) => `<option value="${esc(c)}">`).join('')}</datalist>
        <label for="sizes">Sizes <span class="hint">(optional, separated by commas, e.g. <code>S, M, L, XL</code> or <code>39, 40, 41, 42, 43</code>. Buyers must pick one.)</span></label>
        <input id="sizes" name="sizes" maxlength="400" value="${esc((p.sizes || '').split(',').join(', '))}">
        <label for="description">Description</label>
        <textarea id="description" name="description" rows="5" maxlength="3000" placeholder="Size, colour, condition, what's included…">${esc(p.description)}</textarea>

        <label for="image">Photo <span class="hint">(JPG, PNG or WEBP, up to 5 MB)</span></label>
        <input id="image" name="image" type="file" accept="image/jpeg,image/png,image/webp,image/gif">
        <img id="preview" class="img-preview ${p.image ? '' : 'hidden'}" src="${esc(p.image)}" alt="Photo preview">
        ${p.image ? '<label class="inline"><input type="checkbox" id="removeImage"> Remove the photo</label>' : ''}

        <label class="inline"><input type="checkbox" id="active" ${p.active ? 'checked' : ''}> Show this item in the shop</label>

        <div id="err" class="banner err hidden" role="alert"></div>
        <div class="actions-bar">
          <button class="btn" type="submit">${isNew ? 'Post item' : 'Save changes'}</button>
          ${isNew ? '' : '<a class="btn secondary" href="/product?id=' + p.id + '" target="_blank">View in shop ↗</a>'}
          ${isNew ? '' : '<button class="btn danger" type="button" id="delete">Delete item</button>'}
        </div>
      </form>`;

    document.getElementById('image').addEventListener('change', (e) => {
      const file = e.target.files[0];
      const img = document.getElementById('preview');
      if (file) { img.src = URL.createObjectURL(file); img.classList.remove('hidden'); }
    });

    document.getElementById('pform').addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = new FormData(e.target);
      form.set('active', document.getElementById('active').checked ? '1' : '0');
      if (document.getElementById('removeImage')?.checked) form.set('removeImage', '1');
      if (!document.getElementById('image').files.length) form.delete('image');
      const btn = e.target.querySelector('button[type=submit]');
      btn.disabled = true;
      try {
        await api(isNew ? '/api/admin/products' : '/api/admin/products/' + p.id, { method: isNew ? 'POST' : 'PUT', body: form });
        toast(isNew ? 'Item posted ✓' : 'Saved ✓');
        location.hash = 'products';
      } catch (err) {
        const box = document.getElementById('err');
        box.textContent = err.message;
        box.classList.remove('hidden');
        btn.disabled = false;
      }
    });

    document.getElementById('delete')?.addEventListener('click', async () => {
      if (!confirm(`Delete "${p.name}"? Past orders keep their record. To stop selling it for a while, untick "Show this item" instead.`)) return;
      try {
        await api('/api/admin/products/' + p.id, { method: 'DELETE' });
        toast('Item deleted');
        location.hash = 'products';
      } catch (err) { toast(err.message, true); }
    });
  }

  // ======================================================================
  // SETTINGS
  // ======================================================================
  async function settingsPage() {
    const s = await api('/api/admin/settings');
    const f = Shop.factor(s.currency);
    const text = (key, label, hint = '', type = 'text') => `
      <label for="${key}">${label} ${hint ? `<span class="hint">${hint}</span>` : ''}</label>
      <input id="${key}" name="${key}" type="${type}" value="${esc(s[key])}">`;

    view.innerHTML = `
      <h1>Settings</h1>
      <form class="panel" id="sform">
        <h2>Shop</h2>
        ${text('shop_name', 'Shop name *')}
        ${text('tagline', 'Short tagline')}
        <label for="about">Welcome text <span class="hint">(shown at the top of the shop)</span></label>
        <textarea id="about" name="about" rows="3">${esc(s.about)}</textarea>

        <h2>Money &amp; delivery</h2>
        <div class="row">
          <div>${text('currency', 'Currency code', '(USD, EUR, GBP, KES, NGN, ZAR…)')}</div>
          <div><label for="delivery_fee">Delivery fee</label>
            <input id="delivery_fee" name="delivery_fee" type="number" min="0" step="any" value="${Number(s.delivery_fee) / f}"></div>
        </div>
        <label for="free_delivery_over">Free delivery for orders over <span class="hint">(0 = never free)</span></label>
        <input id="free_delivery_over" name="free_delivery_over" type="number" min="0" step="any" value="${Number(s.free_delivery_over) / f}">
        <label for="delivery_info">Delivery information <span class="hint">(shown to buyers)</span></label>
        <textarea id="delivery_info" name="delivery_info" rows="2">${esc(s.delivery_info)}</textarea>
        <p class="small muted">⚠️ If you change the currency, check your item prices too: they are not converted.</p>

        <h2>How buyers can pay</h2>
        <label class="inline"><input type="checkbox" id="card_enabled" ${s.card_enabled === '1' ? 'checked' : ''}> Pay now by card (Stripe)
          ${me.paymentMode === 'demo' ? '<span class="tag low">demo mode</span>' : `<span class="tag">${me.paymentMode}</span>`}</label>
        <label class="inline"><input type="checkbox" id="cod_enabled" ${s.cod_enabled === '1' ? 'checked' : ''}> Pay on delivery (cash / mobile money)</label>

        <h2>Contact details <span class="hint">(shown at the bottom of every page)</span></h2>
        <div class="row">
          <div>${text('contact_phone', 'Phone')}</div>
          <div>${text('contact_email', 'Email', '', 'email')}</div>
        </div>
        ${text('shop_address', 'Address or area')}
        ${text('notify_email', 'Send new-order emails to', '(leave empty to use your contact email)', 'email')}

        <div id="err" class="banner err hidden" role="alert"></div>
        <p><button class="btn" type="submit">Save settings</button></p>
      </form>

      <form class="panel" id="pwform">
        <h2>Change your password</h2>
        <label for="current">Current password</label>
        <input id="current" type="password" autocomplete="current-password" required>
        <label for="next">New password <span class="hint">(at least 8 characters)</span></label>
        <input id="next" type="password" autocomplete="new-password" minlength="8" required>
        <p><button class="btn secondary" type="submit">Change password</button></p>
      </form>`;

    document.getElementById('sform').addEventListener('submit', async (e) => {
      e.preventDefault();
      const body = Object.fromEntries(new FormData(e.target));
      body.card_enabled = document.getElementById('card_enabled').checked;
      body.cod_enabled = document.getElementById('cod_enabled').checked;
      try {
        await api('/api/admin/settings', { method: 'PUT', body });
        info = await Shop.api('/api/shop');
        document.getElementById('shop-link').textContent = `${info.name} ↗`;
        document.getElementById('err').classList.add('hidden');
        toast('Settings saved ✓');
        await settingsPage();
      } catch (err) {
        const box = document.getElementById('err');
        box.textContent = err.message;
        box.classList.remove('hidden');
      }
    });

    document.getElementById('pwform').addEventListener('submit', async (e) => {
      e.preventDefault();
      try {
        await api('/api/admin/password', { method: 'POST', body: { current: document.getElementById('current').value, next: document.getElementById('next').value } });
        e.target.reset();
        toast('Password changed ✓');
      } catch (err) { toast(err.message, true); }
    });
  }

  route();
})();
