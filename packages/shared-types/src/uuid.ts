import { v7 as uuidv7, validate, version } from "uuid";

const UUID_V7_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * Generates a time-sortable UUIDv7 string for idempotent message keys.
 */
export function generateUuidV7(msecs?: number): string {
  return msecs !== undefined ? uuidv7({ msecs }) : uuidv7();
}

/**
 * Checks whether a string is a valid RFC 9562 UUIDv7 identifier.
 */
export function isUuidV7(value: string): boolean {
  return validate(value) && version(value) === 7 && UUID_V7_REGEX.test(value);
}

/**
 * Extracts the embedded 48-bit Unix millisecond timestamp from a UUIDv7.
 */
export function extractUuidV7TimestampMs(id: string): number {
  if (!isUuidV7(id)) {
    throw new Error(`Invalid UUIDv7: ${id}`);
  }
  const hex = id.replace(/-/g, "").slice(0, 12);
  return Number.parseInt(hex, 16);
}

/**
 * Compares two UUIDv7 identifiers chronologically via lexicographical ordering.
 */
export function compareUuidV7(a: string, b: string): number {
  const normA = a.toLowerCase();
  const normB = b.toLowerCase();
  if (normA < normB) return -1;
  if (normA > normB) return 1;
  return 0;
}
