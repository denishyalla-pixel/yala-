'use strict';
(async () => {
  const { api } = Shop;
  try { await api('/api/admin/me'); location.href = '/admin/'; return; } catch { /* not logged in */ }

  document.getElementById('login').addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = document.getElementById('err');
    err.classList.add('hidden');
    try {
      await api('/api/admin/login', {
        method: 'POST',
        body: { email: document.getElementById('email').value, password: document.getElementById('password').value },
      });
      location.href = '/admin/' + location.hash;
    } catch (ex) {
      err.textContent = ex.message;
      err.classList.remove('hidden');
    }
  });
})();
