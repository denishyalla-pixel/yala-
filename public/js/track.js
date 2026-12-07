// Track order page: list orders made on this device, or look one up by number + phone.
'use strict';
(async () => {
  const { api, esc, date, myOrders } = Shop;
  await Shop.init('track', 'Track your order');

  const list = myOrders.get();
  if (list.length) {
    document.getElementById('mine').classList.remove('hidden');
    document.getElementById('my-list').innerHTML = list.map((o) =>
      `<a href="/order?t=${encodeURIComponent(o.token)}">Order #${esc(o.number)} <span class="small muted">· ${date(o.at)}</span></a>`).join('');
  }

  document.getElementById('track-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = document.getElementById('err');
    err.classList.add('hidden');
    try {
      const { token } = await api('/api/track', {
        method: 'POST',
        body: { number: document.getElementById('number').value.replace(/\D/g, ''), phone: document.getElementById('phone').value },
      });
      location.href = '/order?t=' + encodeURIComponent(token);
    } catch (ex) {
      err.textContent = ex.message;
      err.classList.remove('hidden');
    }
  });
})();
