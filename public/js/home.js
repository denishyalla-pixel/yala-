// Shop home page: list items, search, filter, add to cart.
'use strict';
(async () => {
  const { api, esc, money, cart, toast, productImage } = Shop;
  const info = await Shop.init('shop');

  document.getElementById('shop-name').textContent = info.name;
  document.getElementById('shop-about').textContent = info.about || info.tagline;
  if (info.paymentMode === 'demo' && info.cardEnabled) document.getElementById('demo-banner').classList.remove('hidden');

  const grid = document.getElementById('products');
  const search = document.getElementById('search');
  const category = document.getElementById('category');
  const sort = document.getElementById('sort');

  const categories = await api('/api/categories').catch(() => []);
  category.insertAdjacentHTML('beforeend', categories.map((c) => `<option>${esc(c)}</option>`).join(''));

  async function load() {
    const params = new URLSearchParams({ q: search.value, category: category.value, sort: sort.value });
    try {
      const products = await api('/api/products?' + params);
      if (products.length === 0) {
        grid.innerHTML = `<div class="empty">${search.value || category.value ? 'No items match your search.' : 'No items for sale yet. Please check back soon!'}</div>`;
        return;
      }
      grid.innerHTML = products.map((p) => `
        <article class="card">
          <a class="card-link" href="/product?id=${p.id}">
            ${productImage(p)}
            <div class="body">
              <h3>${esc(p.name)}</h3>
              <div class="price">${money(p.price_cents)}</div>
              ${p.stock === 0 ? '<span class="tag soldout">Sold out</span>'
                : p.stock <= 3 ? `<span class="tag low">Only ${p.stock} left</span>` : ''}
              ${p.category ? `<span class="tag">${esc(p.category)}</span>` : ''}
              ${p.sizes ? `<div class="size-note">Sizes: ${esc(Shop.sizesOf(p).join(', '))}</div>` : ''}
            </div>
          </a>
          <div class="actions">
            ${p.stock > 0 && p.sizes
              ? `<a class="btn block" href="/product?id=${p.id}">Choose size</a>`
              : `<button class="btn block" data-add="${p.id}" ${p.stock === 0 ? 'disabled' : ''}>
                   ${p.stock === 0 ? 'Sold out' : 'Add to cart'}
                 </button>`}
          </div>
        </article>`).join('');
    } catch (err) {
      grid.innerHTML = `<div class="empty">${esc(err.message)}</div>`;
    }
  }

  // One click handler for all "Add to cart" buttons.
  grid.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-add]');
    if (!btn) return;
    cart.add(Number(btn.dataset.add));
    toast('Added to cart ✓');
  });

  let timer;
  search.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(load, 250); });
  category.addEventListener('change', load);
  sort.addEventListener('change', load);
  document.getElementById('filters').addEventListener('submit', (e) => { e.preventDefault(); load(); });

  load();
})();
