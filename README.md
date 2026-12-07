# My Shop: your own online store

An online shop you own and control. You post items for sale. Buyers see the price, pay, and
confirm when their order is delivered.

## What it does

**For buyers**
- Browse items with photos, prices and stock levels; search and filter by category
- Cart with delivery fee (and optional free delivery over an amount)
- Checkout: name, phone, address, then **pay by card** (Stripe) or **pay on delivery**
- Order page showing each step: Placed → Paid → On the way → Delivered
- **"I received my order"** button to confirm delivery
- Find an order with its number + phone; orders made on the same phone are remembered
- Delivery, returns, terms and privacy page
- Works on phones and computers

**For you (the seller), at `/admin`**
- Password-protected login
- Dashboard: orders to send, money received, low-stock warnings
- Post, edit, hide and delete items, with photo upload
- Orders: mark as sent, add a delivery note for the buyer (e.g. the rider's phone number),
  mark delivered, mark cash received, cancel and refund, print a packing slip, download all orders as a spreadsheet (CSV)
- Settings: shop name, currency, delivery fee, payment methods, contact details, password

**Behind the scenes**
- Prices are always taken from the database, so a buyer can't change what they pay
- Stock is held as soon as an order is placed and put back if it's cancelled.
  Orders left unpaid are cancelled automatically after 2 hours.
- Card details are typed on Stripe's secure page; your shop never sees them
- Emails to the buyer (receipt, "on its way") and to you (new order, delivery confirmed)
- Security: hashed passwords, limits on login attempts, checks that uploaded photos are real images,
  protection against fake payment messages and against other websites sending requests in your name

---

## 1. Run it on your computer

You need **Node.js version 22.5 or newer**. Download it from https://nodejs.org and choose the LTS version.

Open a terminal in this folder and run:

```bash
npm install
```

```bash
npm run create-admin
```

(Enter the email and password you'll use to log in as the seller.)

```bash
npm start
```

Now open:
- **http://localhost:3000**: your shop
- **http://localhost:3000/admin**: the seller area

The shop starts in **demo mode**: you can try the whole flow (order, pay, send, confirm delivery)
without any real money. Three example items are added so the shop isn't empty; delete them
in the seller area.

> Forgot your password? Run `npm run create-admin` again with the same email to set a new one.

---

## 2. Taking real payments (Stripe)

Stripe accepts cards (plus Apple Pay, Google Pay and more) in about 50 countries.

1. Create an account at https://stripe.com
2. In the Stripe dashboard, open **Developers → API keys** and copy the **Secret key** (`sk_test_...`).
3. Copy `.env.example` to a new file called `.env` and set:
   ```
   STRIPE_SECRET_KEY=sk_test_...
   ```
4. Restart the shop. Pay with the test card `4242 4242 4242 4242`, any future date and any CVC.
5. **Webhook** (so Stripe can tell your shop when a payment succeeds, even if the buyer closes the page):
   - When the shop is online: Stripe dashboard → **Developers → Webhooks → Add endpoint**
     - URL: `https://YOUR-SITE/webhooks/stripe`
     - Events: `checkout.session.completed` and `checkout.session.expired`
     - Copy the **Signing secret** into `.env` as `STRIPE_WEBHOOK_SECRET=whsec_...`
   - On your own computer you can use the Stripe CLI: `stripe listen --forward-to localhost:3000/webhooks/stripe`
6. When everything works, finish Stripe's account activation and replace the test key with your
   **live** key (`sk_live_...`) and the live webhook secret.

**Not in a Stripe country?** Use **pay on delivery** (works everywhere). Card payments can also
be switched to another provider, such as Paystack or Flutterwave (Africa), M-Pesa Daraja (Kenya) or PayPal. Only
`lib/payments.js` and the webhook in `server.js` need to change. The rest of the shop stays the same.

---

## 3. Sending emails

Add your email provider's SMTP details to `.env`. Gmail works with an
"App password"; services like Brevo, Mailgun or Amazon SES also work.

```
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=you@gmail.com
SMTP_PASS=your-app-password
MAIL_FROM="My Shop <you@gmail.com>"
```

Without these settings the shop still works: emails are printed in the terminal instead of being sent.

---

## 4. Putting it online

Any host that runs Node.js and has a **permanent disk** works (for example Render, Railway or Fly.io,
or a small Linux server). The disk matters because your database and photos are saved in the `data/` folder.

General steps (Render as the example):
1. Put this folder on GitHub. The `.gitignore` already leaves out `data/` and `.env`.
2. On Render: **New → Web Service**, choose your repository.
   - Build command: `npm install`
   - Start command: `npm start`
3. Add a **Disk** mounted at `/var/data`.
4. Add environment variables: `NODE_ENV=production`, `TRUST_PROXY=1`, `DATA_DIR=/var/data`,
   `PUBLIC_URL=https://your-site.onrender.com`, plus your Stripe and email settings.
5. After the first deploy, open the host's **Shell** and run `npm run create-admin`.
6. Optional: connect your own domain name (e.g. `www.myshop.com`) in the host's settings.

> **Easiest way on Render:** this folder has a `render.yaml` file. On render.com choose **New → Blueprint**, pick your GitHub repository, and fill in `ADMIN_EMAIL` and `ADMIN_PASSWORD` when asked. Render then sets up the server, the disk and your seller login for you.

### Checklist before you start selling
- [ ] Seller account created with a strong password
- [ ] Example items deleted, your real items posted with photos
- [ ] Settings: shop name, currency, delivery fee, phone and email filled in
- [ ] `policies.html` read and edited to match how you work (returns, delivery times, laws in your country)
- [ ] Stripe live keys + webhook added (or card payments turned off)
- [ ] Emails set up, and a test order sent to yourself
- [ ] Copy of `data/` saved regularly (it holds all your orders)

---

## 5. How the code is organised (for learning)

```
server.js            The web server: every address the site answers (the "API")
lib/db.js            Database tables (products, orders, settings…) and shop settings
lib/orders.js        Order rules: create, pay, send, deliver, cancel
lib/payments.js      Stripe card payments
lib/notify.js        Emails
lib/auth.js          Seller login and password hashing
lib/util.js          Small helpers (money, limits on repeated requests)
scripts/create-admin.js   Creates the seller login
public/              Everything the browser downloads
  index.html, product.html, cart.html, order.html, track.html, policies.html
  css/style.css      All the styling
  js/common.js       Shared browser code: cart, money format, header/footer
  js/*.js            One script per page
  admin/             The seller area
data/                Created when the shop runs: shop.db (database) and uploads/ (photos)
```

**How an order flows:**

```
Buyer: cart.html ──POST /api/orders──► server checks stock & prices, holds stock
         │
         ├─ card ──► Stripe payment page ──► Stripe calls /webhooks/stripe ──► order "paid"
         └─ pay on delivery ──► order confirmed immediately
                                        │
Seller: admin ──"Mark as sent"──► buyer sees "On the way" + delivery note (and gets an email)
                                        │
Buyer: order.html ──"I received my order"──► order "Delivered" (seller gets an email)
```

Good places to start changing things:
- Colours: the `:root` section at the top of `public/css/style.css`
- Words on the home page: `public/index.html`
- Your policies: `public/policies.html`

Run `npm run dev` while you edit. The server restarts by itself when you save a file.
