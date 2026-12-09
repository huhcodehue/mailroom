// Usage:  npm run user -- <username> <password>
// Creates the user, or resets the password if the username already exists.
import bcrypt from 'bcryptjs';
import { db } from '../src/db.js';

const [username, password] = process.argv.slice(2);
if (!username || !password) {
  console.error('Usage: npm run user -- <username> <password>');
  process.exit(1);
}
if (password.length < 10) {
  console.error('Use a password of at least 10 characters.');
  process.exit(1);
}
const hash = bcrypt.hashSync(password, 12);
const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
if (existing) {
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, existing.id);
  console.log(`Password updated for "${username}".`);
} else {
  db.prepare('INSERT INTO users (username, password_hash, created_at) VALUES (?,?,?)').run(username, hash, Date.now());
  console.log(`User "${username}" created.`);
}
