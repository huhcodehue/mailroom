import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import rateLimit from 'express-rate-limit';
import { db } from './db.js';
import { config } from './config.js';

const COOKIE = 'mr_session';
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', 12);

export function requireAuth(req, res, next) {
  try {
    const { uid } = jwt.verify(req.cookies[COOKIE] || '', config.sessionSecret);
    const user = db.prepare('SELECT id, username FROM users WHERE id = ?').get(uid);
    if (!user) throw new Error('no user');
    req.user = user;
    next();
  } catch {
    res.status(401).json({ error: 'Not signed in' });
  }
}

export const authRouter = express.Router();

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many sign-in attempts. Try again in 15 minutes.' },
});

authRouter.post('/login', loginLimiter, async (req, res) => {
  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');
  const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
  const ok = await bcrypt.compare(password, user ? user.password_hash : DUMMY_HASH); // constant-ish time
  if (!user || !ok) return res.status(401).json({ error: 'Wrong username or password.' });
  const token = jwt.sign({ uid: user.id }, config.sessionSecret, { expiresIn: '7d' });
  res.cookie(COOKIE, token, {
    httpOnly: true,
    secure: config.cookieSecure,
    sameSite: 'lax',
    maxAge: 7 * 24 * 3600 * 1000,
    path: '/',
  });
  res.json({ user: { id: user.id, username: user.username } });
});

authRouter.post('/logout', (req, res) => {
  res.clearCookie(COOKIE, { path: '/' });
  res.json({ ok: true });
});

authRouter.get('/me', requireAuth, (req, res) => res.json({ user: req.user }));
