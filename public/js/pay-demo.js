// Demo-mode payment page: pretends to take payment so the whole flow can be tried out.
'use strict';
(async () => {
  const { api, money, toast, param } = Shop;
  await Shop.init('', 'Demo payment');
  const token = param('t') || '';
  const orderUrl = '/order?t=' + encodeURIComponent(token);
  document.getElementById('back').href = orderUrl + '&cancelled=1';

  try {
    const o = await api('/api/orders/' + encodeURIComponent(token));
    if (o.status !== 'pending_payment') { location.href = orderUrl; return; }
    document.getElementById('summary').textContent = `Order #${o.number} · Total ${money(o.total, o.currency)}`;
    document.getElementById('ok').disabled = false;
  } catch (err) {
    document.getElementById('summary').textContent = err.message;
  }

  document.getElementById('ok').addEventListener('click', async (e) => {
    e.target.disabled = true;
    try {
      await api(`/api/orders/${encodeURIComponent(token)}/demo-pay`, { method: 'POST' });
      location.href = orderUrl + '&paid=1';
    } catch (err) { toast(err.message, true); e.target.disabled = false; }
  });
})();
