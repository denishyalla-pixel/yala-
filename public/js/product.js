// One item's page: big picture, description, choose size and how many, add to cart.
'use strict';
(async () => {
  const { api, esc, money, cart, toast, productImage, param, sizesOf } = Shop;
  const info = await Shop.init('shop');
  const box = document.getElementById('product');

  let p;
  try {
    p = await api('/api/products/' + encodeURIComponent(param('id') || ''));
  } catch (err) {
    box.innerHTML = `<div class="empty">${esc(err.message)} <a href="/">See all items</a></div>`;
    return;
  }
  document.title = `${p.name} · ${info.name}`;

  const sizes = sizesOf(p);
  const inCart = cart.qtyOf(p.id);
  const maxQty = Math.max(0, Math.min(99, p.stock - inCart));

  box.innerHTML = `
    <div class="product">
      <div>${productImage(p)}</div>
      <div>
        <h1>${esc(p.name)}</h1>
        ${p.category ? `<span class="tag">${esc(p.category)}</span>` : ''}
        <p class="price">${money(p.price_cents)}</p>
        <p>${p.stock === 0 ? '<span class="tag soldout">Sold out</span>'
          : p.stock <= 3 ? `<span class="tag low">Only ${p.stock} left</span>` : '<span class="tag">In stock</span>'}</p>
        ${p.description ? `<p class="pre">${esc(p.description)}</p>` : ''}

        ${p.stock > 0 ? `
          ${sizes.length ? `
            <fieldset class="sizes" id="sizes">
              <legend>Choose your size</legend>
              ${sizes.map((s) => `<label><input type="radio" name="size" value="${esc(s)}"><span>${esc(s)}</span></label>`).join('')}
            </fieldset>` : ''}
          <div class="buy-row">
            <div class="qty">
              <button type="button" id="minus" aria-label="Fewer">−</button>
              <input id="qty" type="number" min="1" max="${Math.max(1, maxQty)}" value="1" aria-label="How many">
              <button type="button" id="plus" aria-label="More">+</button>
            </div>
            <button class="btn" id="add" ${maxQty === 0 ? 'disabled' : ''}>Add to cart</button>
            <button class="btn success" id="buy" ${maxQty === 0 ? 'disabled' : ''}>Buy now</button>
          </div>
          ${inCart ? `<p class="small muted">You already have ${inCart} in your cart. <a href="/cart">View cart</a></p>` : ''}
        ` : ''}

        <div class="panel small">
          <b>🚚 Delivery</b><br>${esc(info.deliveryInfo)}
          ${info.freeDeliveryOver > 0 ? `<br>Free delivery on orders over ${money(info.freeDeliveryOver)}.` : ''}
        </div>
      </div>
    </div>`;

  if (p.stock === 0) return;
  const qty = document.getElementById('qty');
  const clamp = () => { qty.value = Math.max(1, Math.min(Math.max(1, maxQty), Math.floor(Number(qty.value) || 1))); };
  document.getElementById('minus').addEventListener('click', () => { qty.value = Number(qty.value) - 1; clamp(); });
  document.getElementById('plus').addEventListener('click', () => { qty.value = Number(qty.value) + 1; clamp(); });
  qty.addEventListener('change', clamp);

  // Returns the chosen size, '' if the item has no sizes, or null if a size is still needed.
  function chosenSize() {
    if (!sizes.length) return '';
    const picked = document.querySelector('input[name=size]:checked');
    if (!picked) {
      toast('Please choose a size first', true);
      document.getElementById('sizes').scrollIntoView({ behavior: 'smooth', block: 'center' });
      return null;
    }
    return picked.value;
  }

  document.getElementById('add').addEventListener('click', () => {
    const size = chosenSize();
    if (size === null) return;
    clamp(); cart.add(p.id, Number(qty.value), size);
    toast(size ? `Added size ${size} to cart ✓` : 'Added to cart ✓');
    setTimeout(() => location.reload(), 700);
  });
  document.getElementById('buy').addEventListener('click', () => {
    const size = chosenSize();
    if (size === null) return;
    clamp(); cart.add(p.id, Number(qty.value), size); location.href = '/cart';
  });
})();
