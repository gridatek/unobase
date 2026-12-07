import assert from 'node:assert/strict';
import { test } from 'node:test';

import { flywayChecksum } from '../../core/src/migrations/checksum.ts';

/**
 * Expected values computed by Flyway 13.13.0 itself (ChecksumCalculator on files with this content). They pin the
 * edge cases: line endings, byte order marks, blank lines, non-ASCII text. The integration test also compares with
 * the checksums Flyway stores for the real db/ files.
 */
const FLYWAY: [string, string, number][] = [
  ['one line', 'SELECT 1;\n', 78787420],
  ['CRLF line endings', 'SELECT 1;\r\nSELECT 2;\r\n', -1665099012],
  ['byte order mark at the start is ignored', '﻿SELECT 1;\n', 78787420],
  ['lone CR, blank lines, no final newline', 'line1\rline2\n\n\nline3', -836085548],
  ['non-ASCII text (UTF-8)', "-- héllo wörld ✓\nSELECT 'ü';\n", 1068642638],
  ['empty file', '', 0],
  ['only a byte order mark', '﻿', 0],
  ['byte order mark inside a line is kept', 'a﻿b\n', -444179588],
  ['byte order mark on the second line is kept', '\n﻿x', 1540412666],
  ['spaces and tabs are kept', '  indented  \t\n\ttabs\t \n', -1321961881],
  ['characters outside the BMP', 'emoji \u{1F680}\n', -1486874303],
];

for (const [name, content, expected] of FLYWAY) {
  test(`checksum matches Flyway: ${name}`, () => {
    assert.equal(flywayChecksum(content), expected);
    assert.equal(flywayChecksum(Buffer.from(content, 'utf8')), expected);
  });
}
