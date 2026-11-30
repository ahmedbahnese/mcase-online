// Shared password hashing helpers (audit 2026-11-30, C5).
// Stored passwords must never be plaintext. Format: `scrypt$<salt-hex>$<hash-hex>`
// (scrypt N=16384, r=8, p=1, 64-byte key). Legacy plaintext values are still
// accepted once on login (verify-then-rehash) so existing installs keep working,
// and are re-hashed + stored immediately after a successful login.
import { scrypt, randomBytes, timingSafeEqual } from "node:crypto";
import type { BinaryLike, ScryptOptions } from "node:crypto";

// `promisify(scrypt)` resolves to the 3-arg overload (no options), so a
// 4-arg call with `{ N, r, p }` fails typecheck (TS2554). Wrap the callback
// form explicitly instead; runtime behaviour is unchanged.
function scryptAsync(
  password: BinaryLike,
  salt: BinaryLike,
  keylen: number,
  options: ScryptOptions,
): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, keylen, options, (err, derivedKey) => {
      if (err) reject(err);
      else resolve(derivedKey as Buffer);
    });
  });
}
const HASH_PREFIX = "scrypt$";

export function isHashedPassword(value: string | null | undefined): boolean {
  return typeof value === "string" && value.startsWith(HASH_PREFIX);
}

export async function hashPassword(plaintext: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = (await scryptAsync(plaintext, salt, 64, { N: 16384, r: 8, p: 1 })) as Buffer;
  return `${HASH_PREFIX}${salt.toString("hex")}$${hash.toString("hex")}`;
}

/** Constant-time string comparison (length-mismatch safe). */
function timingSafeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Verify a supplied password against a stored value.
 * Returns "hash" (scrypt match), "legacy" (plaintext match — caller must re-hash
 * and store), or "mismatch". Never throws on a malformed stored value.
 */
export async function verifyPassword(
  supplied: string,
  stored: string | null | undefined,
): Promise<"hash" | "legacy" | "mismatch"> {
  if (!stored) return "mismatch";
  if (isHashedPassword(stored)) {
    try {
      const [, saltHex, hashHex] = stored.split("$");
      if (!saltHex || !hashHex) return "mismatch";
      const hash = (await scryptAsync(supplied, Buffer.from(saltHex, "hex"), 64, {
        N: 16384,
        r: 8,
        p: 1,
      })) as Buffer;
      return timingSafeCompare(hash.toString("hex"), hashHex) ? "hash" : "mismatch";
    } catch {
      return "mismatch";
    }
  }
  // Legacy plaintext value (pre-C5 installs): accept once, caller re-hashes.
  return timingSafeCompare(supplied, stored) ? "legacy" : "mismatch";
}
