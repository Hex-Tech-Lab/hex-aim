import { randomBytes } from 'node:crypto';

/**
 * Opaque, stable student identifier (ADR-006).
 *
 * Format: `stu_` + 12 lowercase RFC 4648 base32 characters = 60 bits of randomness.
 * The ID carries no name, school, class or year, so it can be stored in code, logs,
 * Redis keys and Git history without exposing a child's identity.
 */
export const OPAQUE_STUDENT_ID_PREFIX = 'stu_';
export const OPAQUE_STUDENT_ID_SUFFIX_LENGTH = 12;
const BASE32_ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

/** Shape check for an opaque ID produced by the generator. */
export const OPAQUE_STUDENT_ID_PATTERN = /^stu_[a-z2-7]{12}$/;

/** Random byte source. Injected in tests; production uses `crypto.randomBytes`. */
export type RandomByteSource = (size: number) => Buffer;

/**
 * Generates one opaque student ID.
 * Uses the top 60 bits of 8 random bytes, so every base32 symbol is uniform (no modulo bias).
 */
export function generateOpaqueStudentId(source: RandomByteSource = randomBytes): string {
  const bytes = source(8);
  if (bytes.length < 8) {
    throw new Error('generateOpaqueStudentId: random source returned fewer than 8 bytes');
  }
  let bits = 0n;
  for (const byte of bytes.subarray(0, 8)) {
    bits = (bits << 8n) | BigInt(byte);
  }
  let suffix = '';
  for (let i = 0; i < OPAQUE_STUDENT_ID_SUFFIX_LENGTH; i++) {
    const shift = BigInt(64 - 5 * (i + 1));
    suffix += BASE32_ALPHABET[Number((bits >> shift) & 31n)];
  }
  return OPAQUE_STUDENT_ID_PREFIX + suffix;
}

/** True when the value has the opaque student ID shape. */
export function isOpaqueStudentId(value: string): boolean {
  return OPAQUE_STUDENT_ID_PATTERN.test(value);
}
