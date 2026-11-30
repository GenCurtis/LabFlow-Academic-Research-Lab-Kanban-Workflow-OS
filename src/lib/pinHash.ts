import crypto from 'crypto';
import { sha256Hex } from '@/utils/pin';

const SCRYPT_KEY_LENGTH = 64;
const SCRYPT_SALT_BYTES = 16;

function timingSafeEqualHex(actualHex: string, expectedHex: string): boolean {
  const actual = Buffer.from(actualHex, 'hex');
  const expected = Buffer.from(expectedHex, 'hex');
  if (actual.length !== expected.length || actual.length === 0) return false;
  return crypto.timingSafeEqual(actual, expected);
}

/**
 * Server-only PIN hashing. scrypt is deliberately slower than the legacy
 * salted SHA-256 so a stolen store cannot be brute-forced at hash speed.
 */
export function hashMemberPin(pin: string): string {
  const salt = crypto.randomBytes(SCRYPT_SALT_BYTES).toString('hex');
  const derived = crypto.scryptSync(pin.trim(), salt, SCRYPT_KEY_LENGTH).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

function scryptAsync(secret: string, salt: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(secret, salt, SCRYPT_KEY_LENGTH, (error, derived) =>
      error ? reject(error) : resolve(derived)
    );
  });
}

/**
 * Non-blocking variants for request paths. scryptSync stalls the event loop
 * (and, inside withStoreLock, every other request) for each attempt, which an
 * attacker hammering the login endpoint would otherwise turn into a DoS.
 */
export async function hashMemberPinAsync(pin: string): Promise<string> {
  const salt = crypto.randomBytes(SCRYPT_SALT_BYTES).toString('hex');
  const derived = await scryptAsync(pin.trim(), salt);
  return `scrypt$${salt}$${derived.toString('hex')}`;
}

export async function verifyMemberPinAsync(
  candidatePin: string,
  storedPin?: string
): Promise<boolean> {
  const clean = candidatePin.trim();
  if (!storedPin || !clean) return false;
  if (!storedPin.startsWith('scrypt$')) return verifyMemberPin(candidatePin, storedPin);
  const parts = storedPin.split('$');
  if (parts.length !== 3 || !parts[1] || !parts[2]) return false;
  try {
    const actual = await scryptAsync(clean, parts[1]);
    return timingSafeEqualHex(actual.toString('hex'), parts[2]);
  } catch {
    return false;
  }
}

export function needsPinRehash(storedPin?: string): boolean {
  if (!storedPin) return false;
  return !storedPin.startsWith('scrypt$');
}

export function verifyMemberPin(candidatePin: string, storedPin?: string): boolean {
  const clean = candidatePin.trim();
  if (!storedPin || !clean) return false;

  if (storedPin.startsWith('scrypt$')) {
    const parts = storedPin.split('$');
    if (parts.length !== 3) return false;
    const [, salt, expectedHex] = parts;
    if (!salt || !expectedHex) return false;
    try {
      const actual = crypto.scryptSync(clean, salt, SCRYPT_KEY_LENGTH).toString('hex');
      return timingSafeEqualHex(actual, expectedHex);
    } catch {
      return false;
    }
  }

  // Legacy salted SHA-256 from pre-P0 stores. Verify once, then upgrade.
  if (storedPin.startsWith('sha256$')) {
    const parts = storedPin.split('$');
    if (parts.length !== 3) return false;
    const [, salt, expected] = parts;
    if (!salt || !expected) return false;
    return timingSafeEqualHex(sha256Hex(`${salt}:${clean}`), expected);
  }

  // Plaintext PINs are no longer accepted: an operator who still has one must
  // reset that member's PIN through the admin console.
  return false;
}
