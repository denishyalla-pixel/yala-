// Creates the seller's login, or resets the password if the email already exists.
// Run with:  npm run create-admin
'use strict';
try { process.loadEnvFile(); } catch { /* no .env */ }
const readline = require('readline/promises');
const { db } = require('../lib/db');
const { hashPassword } = require('../lib/auth');

(async () => {
  let [email, password] = process.argv.slice(2);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  if (!email) email = await rl.question('Seller email: ');
  if (!password) password = await rl.question('Password (at least 8 characters): ');
  rl.close();

  email = String(email).trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { console.error('That is not a valid email.'); process.exit(1); }
  if (String(password).length < 8) { console.error('The password must be at least 8 characters.'); process.exit(1); }

  const existing = db.prepare('SELECT id FROM admins WHERE email = ?').get(email);
  if (existing) {
    db.prepare('UPDATE admins SET password_hash = ? WHERE id = ?').run(hashPassword(password), existing.id);
    db.prepare('DELETE FROM sessions WHERE admin_id = ?').run(existing.id);
    console.log(`Password updated for ${email}.`);
  } else {
    db.prepare('INSERT INTO admins (email, password_hash, created_at) VALUES (?, ?, ?)').run(email, hashPassword(password), Date.now());
    console.log(`Seller account created for ${email}. Log in at /admin`);
  }
})();
