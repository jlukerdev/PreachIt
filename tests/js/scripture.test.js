'use strict';

// Tests for the JS scripture parser. Shares tests/fixtures/scripture_cases.json
// with tests/python/test_scripture_parser.py. Run: node --test tests/js/*.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');
const { createParser, normalizeAlias } = require(
  path.join(ROOT, 'src/Application/App/electron/src/main/db/scripture.js')
);
const books = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'src/Application/Indexer/data/bible_books.json'), 'utf8')
);
const CASES = JSON.parse(
  fs.readFileSync(path.join(ROOT, 'tests/fixtures/scripture_cases.json'), 'utf8')
);
const KEYS = ['book', 'chapter_start', 'verse_start', 'chapter_end', 'verse_end'];
const summary = (refs) => refs.map((r) => Object.fromEntries(KEYS.map((k) => [k, r[k]])));

const parser = createParser({ books });

test('fixture has at least 120 parse cases', () => {
  assert.ok(CASES.cases.length >= 120);
});

test('shared parse cases', async (t) => {
  for (const c of CASES.cases) {
    await t.test(JSON.stringify(c.input), () => {
      const result = parser.parse(c.input);
      if (c.expect === null) {
        assert.deepEqual(result.refs, [], c.note);
        assert.ok(result.error, c.note);
      } else {
        assert.equal(result.error, null, `${c.note}: ${result.error}`);
        assert.deepEqual(summary(result.refs), c.expect, c.note);
      }
    });
  }
});

test('shared prefix cases', async (t) => {
  for (const c of CASES.prefix_cases) {
    await t.test(JSON.stringify(c.input), () => {
      const result = parser.findReferencePrefix(c.input);
      assert.equal(result.rest, c.rest, c.note);
      assert.deepEqual(summary(result.refs), c.expect === null ? [] : c.expect, c.note);
    });
  }
});

test('indexes and display', () => {
  const ref = parser.parse('Rom 8:28-30').refs[0];
  assert.equal(ref.book_id, 45);
  assert.equal(ref.start_idx, 45008028);
  assert.equal(ref.end_idx, 45008030);
  assert.equal(ref.display, 'Romans 8:28-30');
  const chapter = parser.parse('romans 8').refs[0];
  assert.deepEqual([chapter.start_idx, chapter.end_idx], [45008001, 45008039]);

  const displays = {
    'Acts 3:1-4:16': 'Acts 3:1-4:16',
    'Ps 23': 'Psalm 23',
    'Pss 120-134': 'Psalms 120-134',
    Psalms: 'Psalms',
    'Jude 3': 'Jude 1:3',
    Philemon: 'Philemon',
    'Jude 1:1-25': 'Jude',
    'Rom 8:1-39': 'Romans 8',
    'Rom 8-9:5': 'Romans 8:1-9:5',
    '1Cor13:4': '1 Corinthians 13:4',
  };
  for (const [text, display] of Object.entries(displays)) {
    assert.equal(parser.parse(text).refs[0].display, display, text);
  }
  // display round-trips
  const inputs = Object.keys(displays).concat(CASES.cases.filter((c) => c.expect).map((c) => c.input));
  for (const text of inputs) {
    for (const r of parser.parse(text).refs) {
      assert.deepEqual(parser.parse(r.display).refs, [r], r.display);
    }
  }
});

test('error messages', () => {
  assert.match(parser.parse('Romans 17').error, /16 chapters/);
  assert.match(parser.parse('John 3:37').error, /36 verses/);
  assert.ok(parser.parse(null).error);
  assert.ok(parser.findReferencePrefix('romans 17 hope').error);
});

// Same values in tests/python/test_scripture_parser.py
test('canon verse ordinals', () => {
  const expected = {
    'Gen 1:1': [[1, 1]],
    'Genesis 2': [[32, 56]],
    'Rev 22:21': [[31103, 31103]],
    'Romans 8': [[28118, 28156]],
    'Romans 1-11': [[27932, 28246]],
    'Acts 3:1-4:16': [[26998, 27039]],
    'Ps 51:2,7': [[14694, 14694], [14699, 14699]],
  };
  for (const [text, ords] of Object.entries(expected)) {
    assert.deepEqual(parser.parse(text).refs.map((r) => [r.start_ord, r.end_ord]), ords, text);
  }
  const partial = createParser({ books: [{ id: 45, name: 'Romans', chapter_count: 16, aliases: ['Rom'] }] });
  assert.equal(partial.parse('Rom 8').refs[0].start_ord, null);
});

test('shared alias cases', async (t) => {
  for (const c of CASES.alias_cases) {
    await t.test(JSON.stringify(c.input), () => {
      assert.equal(normalizeAlias(c.input), c.expect, c.note);
    });
  }
});

test('normalizeAlias', () => {
  assert.equal(normalizeAlias('1 Cor.'), '1cor');
  assert.equal(normalizeAlias('1Cor'), '1cor');
  assert.equal(normalizeAlias('  Song   of  Songs '), 'song of songs');
  assert.equal(normalizeAlias('I Cor'), 'i cor');
});

test('accepts DB-shaped rows and alias rows', () => {
  const rows = books.map((b) => ({
    id: b.id,
    book_name: b.name,
    testament: b.testament,
    chapter_count: b.chapter_count,
    verse_counts: JSON.stringify(b.verse_counts),
  }));
  const aliases = books.flatMap((b) => b.aliases.map((alias) => ({ alias, book_id: b.id })));
  const p = createParser({ books: rows, aliases });
  assert.deepEqual(p.parse('1Co 13:4').refs, parser.parse('1 Corinthians 13:4').refs.map((r) => ({ ...r })));
  const p2 = createParser({ books: rows, aliases: aliases.map((a) => [a.alias, a.book_id]) });
  assert.equal(p2.lookupBook('Ps').name, 'Psalms');
});

test('conflicting or dangling aliases are rejected', () => {
  assert.throws(() => createParser({ books, aliases: [{ alias: 'Jn', book_id: 1 }] }));
  assert.throws(() => createParser({ books, aliases: [{ alias: 'Foo', book_id: 99 }] }));
});

test('falls back to verse 999 without verse counts', () => {
  const p = createParser({ books: [{ id: 45, name: 'Romans', chapter_count: 16, aliases: ['Rom'] }] });
  const ref = p.parse('Rom 8').refs[0];
  assert.deepEqual([ref.verse_start, ref.verse_end], [1, 999]);
  assert.ok(p.parse('Rom 17').error);
});

test('lookupBook', () => {
  assert.equal(parser.lookupBook('song of songs').name, 'Song of Solomon');
  assert.equal(parser.lookupBook('1 Cor.').id, 46);
  assert.equal(parser.lookupBook('Jo'), null);
});
