import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';

const hashBytes = 64;
const dummySalt = 'b5d531c84d4f628e0a75632c39d96c88';
const dummyHash = scryptSync('invalid-password', dummySalt, hashBytes).toString('hex');

export function normalizeUsername(input) {
  if (typeof input !== 'string' || !/^[a-zA-Z0-9_.@-]{3,120}$/.test(input)) throw new Error('Invalid username');
  return input.toLowerCase();
}

export function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 1024) throw new Error('Password must be 12–1024 characters');
  return { salt, hash: scryptSync(password, salt, hashBytes).toString('hex') };
}

export function verifyPassword(password, salt, expected) {
  const useSalt = typeof salt === 'string' && /^[a-f0-9]{32}$/.test(salt) ? salt : dummySalt;
  const useHash = typeof expected === 'string' && /^[a-f0-9]{128}$/.test(expected) ? expected : dummyHash;
  const input = typeof password === 'string' ? password.slice(0, 1024) : '';
  const actual = scryptSync(input, useSalt, hashBytes);
  return timingSafeEqual(actual, Buffer.from(useHash, 'hex')) && useSalt === salt && useHash === expected;
}

export function newToken() {
  return randomBytes(32).toString('base64url');
}

export function tokenHash(token) {
  return createHash('sha256').update(token).digest('hex');
}

export function normalizeEmail(input) {
  if (typeof input !== 'string') throw new Error('Invalid email');
  const trimmed = input.trim();
  if (!trimmed || trimmed.length > 320 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) throw new Error('Invalid email');
  return { email: trimmed, key: trimmed.toLowerCase() };
}
