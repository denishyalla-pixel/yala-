// Cart & checkout: change amounts, enter delivery details, choose how to pay, place the order.
'use strict';
(async () => {
  const { api, esc, money, cart, myOrders, toast, productImage } = Shop;
  const info = await Shop.init('cart', 'Cart');

  const el = (id) => document.getElementById(id);
  let products = {}; // id -> product, fresh from the server

  // ---------- Payment choices ----------
  const options = [];
  if (info.cardEnabled) {
    options.push(`<label class="pay-option"><input type="radio" name="pay" value="card">
      <span><b>Pay now by card</b>${info.paymentMode === 'demo' ? ' <span class="tag low">demo, no real money</span>' : ''}<br>
      <span class="hint">You'll go to a secure payment page. We never see your card number.</span></span></label>`);
  }
  if (info.codEnabled) {
    options.push(`<label class="pay-option"><input type="radio" name="pay" value="cod">
      <span><b>Pay on delivery</b><br><span class="hint">Pay with cash or mobile money when your order arrives.</span></span></label>`);
  }
  el('pay-options').innerHTML = options.join('') || '<p class="muted">Ordering is closed right now.</p>';
  const firstOption = document.querySelector('input[name=pay]');
  if (firstOption) firstOption.checked = true;
  else el('place').disabled = true;

  // Remember delivery details for next time (only in this browser).
  const savedDetails = JSON.parse(localStorage.getItem('buyerDetails') || '{}');
  for (const key of ['name', 'phone', 'email', 'address', 'city']) if (savedDetails[key]) el(key).value = savedDetails[key];

  // ---------- Draw the cart ----------
  async function loadProducts() {
    const ids = Object.keys(cart.get());
    const results = await Promise.all(ids.map((id) => api('/api/products/' + id).catch(() => null)));
    products = {};
    const c = cart.get();
    let removed = false;
    ids.forEach((id, i) => {
      const p = results[i];
      if (!p || p.stock === 0) { delete c[id]; removed = true; return; }
      products[id] = p;
      if (c[id] > p.stock) { c[id] = p.stock; removed = true; }
    });
    if (removed) {
      cart.save(c);
      el('notice').innerHTML = '<div class="banner warn">Some items sold out or changed, so your cart was updated.</div>';
    }
  }

  function render() {
    const c = cart.get();
    const ids = Object.keys(c).filter((id) => products[id]);
    el('empty').classList.toggle('hidden', ids.length > 0);
    el('checkout').classList.toggle('hidden', ids.length === 0);
    if (ids.length === 0) return;

    el('lines').innerHTML = ids.map((id) => {
      const p = products[id];
      return `<div class="cart-line">
        ${productImage(p, 'placeholder')}
        <div>
          <a href="/product?id=${p.id}"><b>${esc(p.name)}</b></a>
          <div class="small muted">${money(p.price_cents)} each</div>
          <div class="controls">
            <div class="qty">
              <button type="button" data-dec="${id}" aria-label="Fewer">−</button>
              <input type="number" value="${c[id]}" min="1" max="${p.stock}" data-qty="${id}" aria-label="Quantity of ${esc(p.name)}">
              <button type="button" data-inc="${id}" aria-label="More" ${c[id] >= p.stock ? 'disabled' : ''}>+</button>
            </div>
            <button type="button" class="btn secondary small" data-remove="${id}">Remove</button>
          </div>
        </div>
        <b>${money(p.price_cents * c[id])}</b>
      </div>`;
    }).join('');

    const subtotal = ids.reduce((sum, id) => sum + products[id].price_cents * c[id], 0);
    const free = info.freeDeliveryOver > 0 && subtotal >= info.freeDeliveryOver;
    const delivery = free ? 0 : info.deliveryFee;
    el('t-sub').textContent = money(subtotal);
    el('t-del').textContent = delivery === 0 ? 'Free' : money(delivery);
    el('t-total').textContent = money(subtotal + delivery);
    el('free-note').textContent = info.freeDeliveryOver > 0 && !free
      ? `Add ${money(info.freeDeliveryOver - subtotal)} more for free delivery.` : '';
    updateButton();
  }

  function updateButton() {
    const method = document.querySelector('input[name=pay]:checked')?.value;
    el('place').textContent = method === 'card' ? `Continue to payment · ${el('t-total').textContent}` : 'Place order';
    el('secure-note').textContent = method === 'card'
      ? (info.paymentMode === 'demo' ? 'Demo mode: the next page only pretends to take payment.' : '🔒 Payment is handled securely by Stripe.')
      : 'You pay when your order is delivered.';
  }
  el('pay-options').addEventListener('change', updateButton);

  // ---------- Changing amounts ----------
  el('lines').addEventListener('click', (e) => {
    const c = cart.get();
    const t = e.target.closest('button');
    if (!t) return;
    if (t.dataset.inc) cart.set(t.dataset.inc, Math.min(products[t.dataset.inc].stock, c[t.dataset.inc] + 1));
    if (t.dataset.dec) cart.set(t.dataset.dec, c[t.dataset.dec] - 1);
    if (t.dataset.remove) cart.set(t.dataset.remove, 0);
    render();
  });
  el('lines').addEventListener('change', (e) => {
    const id = e.target.dataset.qty;
    if (!id) return;
    const n = Math.floor(Number(e.target.value)) || 0;
    cart.set(id, Math.max(0, Math.min(products[id].stock, n)));
    render();
  });

  // ---------- Placing the order ----------
  function showError(msg) {
    el('form-error').textContent = msg;
    el('form-error').classList.remove('hidden');
  }

  el('order-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    el('form-error').classList.add('hidden');

    const details = {};
    for (const key of ['name', 'phone', 'email', 'address', 'city', 'notes']) details[key] = el(key).value.trim();
    if (!details.name) return showError('Please enter your name.');
    if (details.phone.replace(/\D/g, '').length < 6) return showError('Please enter a valid phone number.');
    if (details.email && !el('email').checkValidity()) return showError('Please check your email address.');
    if (!details.address) return showError('Please enter your delivery address.');
    if (!el('agree').checked) return showError('Please agree to the terms to continue.');

    const btn = el('place');
    btn.disabled = true;
    btn.textContent = 'Please wait…';
    try {
      const result = await api('/api/orders', {
        method: 'POST',
        body: {
          ...details,
          paymentMethod: document.querySelector('input[name=pay]:checked').value,
          items: Object.entries(cart.get()).map(([productId, qty]) => ({ productId: Number(productId), qty })),
        },
      });
      const { notes, ...toRemember } = details;
      localStorage.setItem('buyerDetails', JSON.stringify(toRemember));
      myOrders.add(result.token, result.number);
      cart.clear();
      location.href = result.redirectUrl;
    } catch (err) {
      showError(err.message);
      btn.disabled = false;
      updateButton();
      await loadProducts(); // stock may have changed
      render();
    }
  });

  await loadProducts();
  render();
})();
