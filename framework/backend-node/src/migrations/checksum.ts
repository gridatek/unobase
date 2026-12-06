import { crc32 } from 'node:zlib';

/**
 * Flyway's checksum of a SQL file, as stored in `flyway_schema_history.checksum`.
 *
 * Flyway (ChecksumCalculator) reads the file as UTF-8 line by line, removes a byte order mark at the very start,
 * and feeds each line without its line ending (`\n`, `\r\n` or `\r`) to a CRC32. Empty lines add nothing, so this
 * equals the CRC32 of the text with every `\r` and `\n` removed. The result is a signed 32-bit integer, as Flyway (Java) stores it.
 */
export function flywayChecksum(content: string | Uint8Array): number {
  let text = typeof content === 'string' ? content : Buffer.from(content).toString('utf8');
  if (text.charCodeAt(0) === 0xfeff) {
    text = text.slice(1);
  }
  return crc32(Buffer.from(text.replace(/[\r\n]/g, ''), 'utf8')) | 0;
}
