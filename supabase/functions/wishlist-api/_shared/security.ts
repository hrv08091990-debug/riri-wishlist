export type StoredAccessCode = { version: 1; salt: string; iterations: number; hash: string };
const encoder = new TextEncoder();

function encode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}
function decode(value: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/u.test(value)) throw new Error("Invalid encoding");
  const normal = value.replaceAll("-", "+").replaceAll("_", "/");
  const binary = atob(normal.padEnd(Math.ceil(normal.length / 4) * 4, "="));
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}
function bytes(value: Uint8Array): ArrayBuffer {
  const result = new Uint8Array(value.length);
  result.set(value);
  return result.buffer;
}
export function randomToken(size = 32): string {
  if (!Number.isInteger(size) || size < 1 || size > 1024) throw new Error("Invalid token size");
  return encode(crypto.getRandomValues(new Uint8Array(size)));
}
export async function sha256(value: string): Promise<string> {
  return encode(new Uint8Array(await crypto.subtle.digest("SHA-256", encoder.encode(value))));
}
export function constantTimeEqual(a: string, b: string): boolean {
  const left = encoder.encode(a), right = encoder.encode(b);
  let mismatch = left.length ^ right.length;
  for (let i = 0; i < Math.max(left.length, right.length); i++) mismatch |= (left[i] ?? 0) ^ (right[i] ?? 0);
  return mismatch === 0;
}
async function signature(payload: string, secret: string): Promise<string> {
  if (!secret) throw new Error("Missing signing key");
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return encode(new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(payload))));
}
export async function signToken(payload: Record<string, unknown>, secret: string): Promise<string> {
  const encoded = encode(encoder.encode(JSON.stringify(payload)));
  if (encoded.length > 12000) throw new Error("Token too large");
  return `${encoded}.${await signature(encoded, secret)}`;
}
export async function verifyToken(token: string, secret: string): Promise<Record<string, unknown> | null> {
  try {
    if (!token || token.length > 16384) return null;
    const parts = token.split(".");
    if (parts.length !== 2 || !parts.every(part => /^[A-Za-z0-9_-]+$/u.test(part))) return null;
    if (!constantTimeEqual(await signature(parts[0], secret), parts[1])) return null;
    const payload: unknown = JSON.parse(new TextDecoder().decode(decode(parts[0])));
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
    const value = payload as Record<string, unknown>;
    if (typeof value.exp !== "number" || !Number.isSafeInteger(value.exp) || value.exp <= Math.floor(Date.now() / 1000)) return null;
    return value;
  } catch { return null; }
}
async function pbkdf2(value: string, salt: string, iterations: number): Promise<string> {
  const material = await crypto.subtle.importKey("raw", encoder.encode(value), "PBKDF2", false, ["deriveBits"]);
  const result = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: bytes(decode(salt)), iterations }, material, 256);
  return encode(new Uint8Array(result));
}
export async function createStoredAccessCode(code: string): Promise<StoredAccessCode> {
  const salt = randomToken(16), iterations = 210000;
  return { version: 1, salt, iterations, hash: await pbkdf2(code, salt, iterations) };
}
export async function verifyAccessCode(candidate: string, storedValue: string | null, initialCode: string): Promise<boolean> {
  if (storedValue !== null) {
    try {
      const stored = JSON.parse(storedValue) as StoredAccessCode;
      if (stored.version !== 1 || typeof stored.salt !== "string" || typeof stored.hash !== "string" || !Number.isSafeInteger(stored.iterations) || stored.iterations < 100000 || stored.iterations > 1000000) return false;
      return constantTimeEqual(await pbkdf2(candidate, stored.salt, stored.iterations), stored.hash);
    } catch { return false; }
  }
  if (!initialCode) return false;
  return constantTimeEqual(await sha256(candidate), await sha256(initialCode));
}
async function aesKey(secret: string): Promise<CryptoKey> {
  if (!secret) throw new Error("Missing encryption key");
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(secret));
  return crypto.subtle.importKey("raw", digest, "AES-GCM", false, ["encrypt", "decrypt"]);
}
export async function encryptEmail(email: string, secret: string): Promise<{ cipher: string; iv: string }> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await aesKey(secret), encoder.encode(email.trim().toLowerCase()));
  return { cipher: encode(new Uint8Array(cipher)), iv: encode(iv) };
}
export async function decryptEmail(cipher: string, iv: string, secret: string): Promise<string | null> {
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes(decode(iv)) }, await aesKey(secret), bytes(decode(cipher)));
    return new TextDecoder().decode(plain);
  } catch { return null; }
}
