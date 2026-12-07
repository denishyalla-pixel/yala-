// Order page: shows the status, lets the buyer pay, cancel, or confirm delivery.
'use strict';
(async () => {
  const { api, esc, money, toast, param, date, myOrders } = Shop;
  const info = await Shop.init('track', 'Your order');
  const box = document.getElementById('order');
  const token = param('t');
  let polls = 0;

  if (!token) {
    box.innerHTML = '<div class="empty">No order selected. <a href="/track">Find your order</a></div>';
    return;
  }

  async function load() {
    let o;
    try {
      o = await api('/api/orders/' + encodeURIComponent(token));
    } catch (err) {
      box.innerHTML = `<div class="empty">${esc(err.message)} <a href="/track">Find your order</a></div>`;
      return;
    }
    myOrders.add(token, o.number);
    render(o);

    // Just back from paying: the bank's confirmation can take a few seconds.
    if (param('paid') && o.status === 'pending_payment' && polls < 10) {
      polls++;
      setTimeout(load, 3000);
    }
  }

  function render(o) {
    const cur = o.currency;
    let banner = '';
    if (param('paid') && o.paymentStatus === 'paid') banner = '<div class="banner ok">✅ <b>Payment successful!</b> Thank you for your order.</div>';
    else if (param('paid') && o.status === 'pending_payment') banner = '<div class="banner info">⏳ Confirming your payment… this page will update by itself.</div>';
    else if (param('cancelled') && o.status === 'pending_payment') banner = '<div class="banner warn">The payment was not completed. You can try again below.</div>';
    else if (o.status === 'processing' && o.paymentMethod === 'cod' && o.events.length === 1) banner = '<div class="banner ok">✅ <b>Order placed!</b> You will pay when it is delivered.</div>';

    // Progress steps: Placed → Paid → Sent → Delivered
    const steps = [
      ['Placed', true],
      [o.paymentMethod === 'cod' ? 'Confirmed' : 'Paid', o.status !== 'pending_payment' && o.status !== 'cancelled' || o.paymentStatus !== 'unpaid'],
      ['On the way', o.status === 'shipped' || o.status === 'delivered'],
      ['Delivered', o.status === 'delivered'],
    ];

    box.innerHTML = `
      ${banner}
      <div class="panel">
        <div class="actions-bar">
          <h1 class="grow">Order #${o.number}</h1>
          <span class="status-pill s-${o.status}">${esc(o.statusLabel)}</span>
        </div>
        <p class="muted small">Placed ${date(o.createdAt)} · Keep this page's link to check your order later.</p>
        ${o.status === 'cancelled' ? '' : `<ol class="steps">${steps.map(([label, done]) => `<li class="${done ? 'done' : ''}">${label}</li>`).join('')}</ol>`}

        ${o.trackingNote ? `<div class="banner info"><b>Delivery update:</b> ${esc(o.trackingNote)}</div>` : ''}

        <div class="actions-bar">
          ${o.canPay ? `<button class="btn success big" id="pay">Pay ${money(o.total, cur)} now</button>` : ''}
          ${o.canConfirm ? `<button class="btn success big" id="confirm">✓ I received my order</button>` : ''}
          ${o.canCancel ? `<button class="btn secondary" id="cancel">Cancel order</button>` : ''}
        </div>
        ${o.canConfirm ? `<p class="small muted">Only click this once you have your items in your hands.${o.paymentMethod === 'cod' ? ' Remember to pay the delivery person.' : ''}</p>` : ''}
        ${o.status === 'delivered' ? `<p>🎉 Delivered on ${date(o.deliveredAt)}. Thank you for shopping with us!</p>` : ''}
      </div>

      <div class="detail-grid">
        <section class="panel">
          <h2>Items</h2>
          <table class="list">
            ${o.items.map((i) => `<tr><td>${i.qty} × ${esc(i.name)}${i.size ? ` <b>(size ${esc(i.size)})</b>` : ""}</td><td class="num">${money(i.price * i.qty, cur)}</td></tr>`).join('')}
          </table>
          <table class="totals">
            <tr><td>Items</td><td>${money(o.subtotal, cur)}</td></tr>
            <tr><td>Delivery</td><td>${o.delivery === 0 ? 'Free' : money(o.delivery, cur)}</td></tr>
            <tr class="grand"><td>Total</td><td>${money(o.total, cur)}</td></tr>
          </table>
          <p class="small">Payment: ${o.paymentMethod === 'cod' ? 'Pay on delivery' : 'Card'} ·
            <span class="status-pill p-${o.paymentStatus}">${{ paid: 'Paid', unpaid: 'Not paid yet', refunded: 'Refunded' }[o.paymentStatus]}</span></p>
        </section>

        <section class="panel">
          <h2>Delivery to</h2>
          <p><b>${esc(o.name)}</b><br>${esc(o.phone)}${o.email ? '<br>' + esc(o.email) : ''}</p>
          <p class="pre">${esc(o.address)}${o.city ? '\n' + esc(o.city) : ''}</p>
          ${o.notes ? `<p class="small muted">Your note: ${esc(o.notes)}</p>` : ''}
          <h3>History</h3>
          <ul class="timeline">
            ${o.events.slice().reverse().map((e) => `<li><b>${esc(e.note)}</b><br><span class="small muted">${date(e.at)}</span></li>`).join('')}
          </ul>
        </section>
      </div>

      ${info.contactPhone || info.contactEmail ? `<p class="muted small">Questions about your order? Contact us:
        ${info.contactPhone ? esc(info.contactPhone) : ''} ${info.contactEmail ? esc(info.contactEmail) : ''}</p>` : ''}`;

    document.getElementById('pay')?.addEventListener('click', async (e) => {
      e.target.disabled = true;
      try {
        location.href = (await api(`/api/orders/${encodeURIComponent(token)}/pay`, { method: 'POST' })).redirectUrl;
      } catch (err) { toast(err.message, true); e.target.disabled = false; }
    });

    document.getElementById('cancel')?.addEventListener('click', async () => {
      if (!confirm('Cancel this order?')) return;
      try {
        render(await api(`/api/orders/${encodeURIComponent(token)}/cancel`, { method: 'POST' }));
        toast('Order cancelled');
      } catch (err) { toast(err.message, true); }
    });

    document.getElementById('confirm')?.addEventListener('click', async () => {
      if (!confirm('Confirm that you have received this order?')) return;
      try {
        render(await api(`/api/orders/${encodeURIComponent(token)}/confirm-delivery`, { method: 'POST' }));
        toast('Thank you! Delivery confirmed.');
      } catch (err) { toast(err.message, true); }
    });
  }

  load();
})();
