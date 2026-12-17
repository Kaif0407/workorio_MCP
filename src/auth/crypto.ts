import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

const PKCE_VERIFIER_REGEX = /^[A-Za-z0-9\-._~]{43,128}$/;

export function parseAes256Key(rawKey: string): Buffer {
  const trimmed = rawKey.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    return Buffer.from(trimmed, 'hex');
  }
  const buf = Buffer.from(trimmed, 'base64');
  if (buf.length !== 32) {
    throw new Error('TOKEN_ENCRYPTION_KEY must decode to exactly 32 bytes.');
  }
  return buf;
}

export function encryptString(plaintext: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${authTag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function decryptString(ciphertext: string, key: Buffer): string {
  const parts = ciphertext.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed encrypted payload.');
  }
  const [ivB64, tagB64, dataB64] = parts;
  if (!ivB64 || !tagB64 || !dataB64) {
    throw new Error('Malformed encrypted payload.');
  }
  const iv = Buffer.from(ivB64, 'base64url');
  const authTag = Buffer.from(tagB64, 'base64url');
  const encrypted = Buffer.from(dataB64, 'base64url');
  if (iv.length !== 12 || authTag.length !== 16) {
    throw new Error('Invalid AES-GCM envelope parameters.');
  }
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return decrypted.toString('utf8');
}

export function hmacSha256Hex(value: string, secret: string): string {
  return createHmac('sha256', secret).update(value, 'utf8').digest('hex');
}

export function constantTimeEqualsStrings(a: string, b: string): boolean {
  const aHash = createHash('sha256').update(a, 'utf8').digest();
  const bHash = createHash('sha256').update(b, 'utf8').digest();
  return timingSafeEqual(aHash, bHash);
}

export function generateOpaqueToken(prefix: string, byteLength = 32): string {
  return `${prefix}${randomBytes(byteLength).toString('base64url')}`;
}

export function generateNonce(byteLength = 24): string {
  return randomBytes(byteLength).toString('base64url');
}

export function computePkceS256Challenge(codeVerifier: string): string {
  return createHash('sha256').update(codeVerifier, 'ascii').digest('base64url');
}

export function verifyPkceS256(codeVerifier: string, expectedChallenge: string): boolean {
  if (!PKCE_VERIFIER_REGEX.test(codeVerifier)) {
    return false;
  }
  if (!expectedChallenge || expectedChallenge.length < 43 || expectedChallenge.length > 128) {
    return false;
  }
  const computed = computePkceS256Challenge(codeVerifier);
  return constantTimeEqualsStrings(computed, expectedChallenge);
}

export interface SignedTransactionEnvelope<T> {
  payload: T;
  exp: number;
}

export function signTransactionToken<T>(
  payload: T,
  secret: string,
  ttlSeconds: number
): string {
  const envelope: SignedTransactionEnvelope<T> = {
    payload,
    exp: Date.now() + ttlSeconds * 1000,
  };
  const encoded = Buffer.from(JSON.stringify(envelope), 'utf8').toString('base64url');
  const sig = createHmac('sha256', secret).update(encoded, 'utf8').digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyTransactionToken<T>(token: string, secret: string): T | undefined {
  const parts = token.split('.');
  if (parts.length !== 2) {
    return undefined;
  }
  const [encoded, providedSig] = parts;
  if (!encoded || !providedSig) {
    return undefined;
  }
  const expectedSig = createHmac('sha256', secret).update(encoded, 'utf8').digest('base64url');
  if (!constantTimeEqualsStrings(providedSig, expectedSig)) {
    return undefined;
  }
  try {
    const json = Buffer.from(encoded, 'base64url').toString('utf8');
    const parsed = JSON.parse(json) as SignedTransactionEnvelope<T>;
    if (!parsed || typeof parsed.exp !== 'number' || Date.now() > parsed.exp) {
      return undefined;
    }
    return parsed.payload;
  } catch {
    return undefined;
  }
}
