// For simple pages: draws the header and footer and fills in shop details.
'use strict';
(async () => {
  const info = await Shop.init('', document.body.dataset.title || '');
  const fill = (cls, value) => document.querySelectorAll(cls).forEach((el) => { el.textContent = value; });
  fill('.shop-name', info.name);
  fill('.shop-contact', [info.contactPhone, info.contactEmail].filter(Boolean).join(' / ') || 'the contact details at the bottom of this page');
  fill('.delivery-info', info.deliveryInfo);
})();
