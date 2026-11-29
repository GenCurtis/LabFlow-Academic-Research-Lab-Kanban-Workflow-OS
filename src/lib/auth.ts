import crypto from 'crypto';

export const ADMIN_COOKIE_NAME = 'labflow_admin_session';
export const MEMBER_COOKIE_NAME = 'labflow_member_session';
export const DEFAULT_ADMIN_TTL_MS = 12 * 60 * 60 * 1000; // 12 hours
export const DEFAULT_MEMBER_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days

export interface MemberTokenPayload {
  memberId: string;
  accessRole: string;
  exp: number;
  sv: number;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  if (!storedHash || !storedHash.startsWith('scrypt$')) return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3) return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;

  const actualBuf = crypto.scryptSync(password, salt, 64);
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

export async function verifyPasswordAsync(
  password: string,
  storedHash: string
): Promise<boolean> {
  if (!storedHash || !storedHash.startsWith('scrypt$')) return false;
  const parts = storedHash.split('$');
  if (parts.length !== 3) return false;
  const [, salt, expectedHex] = parts;
  if (!salt || !expectedHex) return false;

  const actualBuf = await new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(password, salt, 64, (error, derivedKey) => {
      if (error) reject(error);
      else resolve(derivedKey);
    });
  });
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

export function generateSessionSecret(): string {
  return crypto.randomBytes(32).toString('hex');
}

export function signAdminToken(
  secret: string,
  expiresAtMs = Date.now() + DEFAULT_ADMIN_TTL_MS,
  sessionVersion = 0
): string {
  const payload = `${expiresAtMs}.${sessionVersion}`;
  const signature = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('hex');
  return `${payload}.${signature}`;
}

export function verifyAdminToken(
  token: string | undefined | null,
  secret: string,
  sessionVersion = 0
): boolean {
  if (!token || !secret) return false;
  const parts = token.split('.');
  if (parts.length !== 3) return false;
  const [expires, version, sigHex] = parts;
  const expiresAtMs = Number(expires);
  const tokenVersion = Number(version);
  if (!Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now()) {
    return false;
  }
  if (!Number.isInteger(tokenVersion) || tokenVersion !== sessionVersion) {
    return false;
  }
  const payload = `${expires}.${version}`;
  const expectedSigHex = crypto
    .createHmac('sha256', secret)
    .update(payload)
    .digest('hex');

  const actualBuf = Buffer.from(sigHex, 'hex');
  if (actualBuf.length !== expectedSigHex.length / 2) return false;
  const expectedBuf = Buffer.from(expectedSigHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return false;
  return crypto.timingSafeEqual(actualBuf, expectedBuf);
}

function signEncodedPayload(secret: string, encodedPayload: string): string {
  return crypto.createHmac('sha256', secret).update(encodedPayload).digest('hex');
}

export function signMemberToken(
  secret: string,
  memberId: string,
  accessRole: string,
  sessionVersion = 0,
  expiresAtMs = Date.now() + DEFAULT_MEMBER_TTL_MS
): string {
  const payload: MemberTokenPayload = {
    memberId,
    accessRole,
    exp: expiresAtMs,
    sv: sessionVersion,
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  return `${encoded}.${signEncodedPayload(secret, encoded)}`;
}

export function verifyMemberToken(
  token: string | undefined | null,
  secret: string
): MemberTokenPayload | null {
  if (!token || !secret) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [encoded, sigHex] = parts;
  if (!encoded || !sigHex) return null;

  const expectedSigHex = signEncodedPayload(secret, encoded);
  const actualBuf = Buffer.from(sigHex, 'hex');
  const expectedBuf = Buffer.from(expectedSigHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(actualBuf, expectedBuf)) return null;

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8')
    ) as Partial<MemberTokenPayload>;
    if (
      typeof parsed.memberId !== 'string' ||
      !parsed.memberId ||
      typeof parsed.accessRole !== 'string' ||
      typeof parsed.exp !== 'number' ||
      typeof parsed.sv !== 'number' ||
      parsed.exp <= Date.now()
    ) {
      return null;
    }
    return {
      memberId: parsed.memberId,
      accessRole: parsed.accessRole,
      exp: parsed.exp,
      sv: parsed.sv,
    };
  } catch {
    return null;
  }
}
