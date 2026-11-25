export const MAX_PERSISTED_RESULT_BYTES = 64 * 1024;

/** JSONB writes a space after every ':' and ',' separator, without indentation. */
function separatorBytes(value: unknown): number {
  if (Array.isArray(value)) return Math.max(0, value.length - 1) + value.reduce((sum, item) => sum + separatorBytes(item), 0);
  if (value !== null && typeof value === 'object') {
    const items = Object.values(value);
    return items.length + Math.max(0, items.length - 1) + items.reduce<number>((sum, item) => sum + separatorBytes(item), 0);
  }
  return 0;
}

/** For validated results containing integer numbers and PostgreSQL-compatible strings.
 * JSON.stringify and JSONB text differ only by separators and irrelevant key order. */
export function jsonbTextBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8') + separatorBytes(value);
}
