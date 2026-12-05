'use strict';

// The full-text query sanitiser (src/main/db/fts.js). The syntax checks run
// every expression through a real FTS5 table when better-sqlite3 loads under
// this Node. Run: node --test tests/js/*.test.js

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { ROOT } = require('./helpers/python_db');

const APP = path.join(ROOT, 'src/Application/App/electron');
const fts = require(path.join(APP, 'src/main/db/fts.js'));

let Database = null;
let skipSql = false;
try {
  Database = require(path.join(APP, 'node_modules/better-sqlite3'));
  new Database(':memory:').close();
} catch (error) {
  skipSql = `better-sqlite3 unavailable under this Node: ${error.message.split('\n')[0]}`;
}

const all = (input) => fts.buildMatchQueries(input).all;
const any = (input) => fts.buildMatchQueries(input).any;

test('words are ANDed and the last one is a prefix', () => {
  assert.equal(all('faith works'), '"faith" "works"*');
  assert.equal(any('faith works'), '"faith" OR "works"*');
  assert.equal(all('grace'), '"grace"*');
  assert.equal(any('grace'), null); // nothing to relax
  assert.equal(all('  faith   works'), '"faith" "works"*');
});

test('only a term still being typed is a prefix', () => {
  assert.equal(all('faith '), '"faith"');
  assert.equal(all('  faith   works  '), '"faith" "works"');
  assert.equal(all('faith OR'), '"faith"');
  assert.equal(all('faith AND'), '"faith"');
  assert.equal(all('faith NOT'), '"faith"');
  assert.equal(all('faith -'), '"faith"');
  assert.equal(all('grace ('), '"grace"');
  assert.equal(all('faith -works'), '("faith") NOT "works"');
  assert.equal(all('"prodigal so'), '"prodigal so"*');
  assert.equal(all('"prodigal so '), '"prodigal so "');
  assert.equal(all('"prodigal son"'), '"prodigal son"');
  assert.equal(all("god's (love)"), '"god\'s" "(love)"*');
});

test('quoted phrases; an unclosed quote is a phrase being typed', () => {
  assert.equal(all('"prodigal son"'), '"prodigal son"');
  assert.equal(all('"prodigal son" father'), '"prodigal son" "father"*');
  assert.equal(all('father "prodigal son"'), '"father" "prodigal son"');
  assert.equal(all('"prodigal so'), '"prodigal so"*');
  assert.equal(all('“smart quotes”'), '"smart quotes"');
  assert.equal(all('foo"bar baz"'), '"foo" "bar baz"');
});

test('exclusions with -word, -"phrase" and NOT', () => {
  assert.equal(all('faith -works'), '("faith") NOT "works"');
  assert.equal(all('faith -"dead works" grace'), '("faith" "grace"*) NOT "dead works"');
  assert.equal(all('faith NOT works'), '("faith") NOT "works"');
  assert.equal(all('--works faith'), '("faith"*) NOT "works"');
  assert.equal(any('faith hope -works'), '("faith" OR "hope") NOT "works"');
  // Only exclusions: nothing to search for
  assert.equal(all('-works'), null);
  // A hyphen inside a word is not an exclusion
  assert.equal(all('self-control'), '"self-control"*');
});

test('OR between words and groups; AND is accepted', () => {
  assert.equal(all('grace OR mercy'), '("grace") OR ("mercy"*)');
  assert.equal(all('faith hope OR love'), '("faith" "hope") OR ("love"*)');
  assert.equal(any('faith hope OR love'), '"faith" OR "hope" OR "love"*');
  assert.equal(all('OR grace OR OR mercy OR'), '("grace") OR ("mercy")');
  assert.equal(all('OR grace OR OR mercy'), '("grace") OR ("mercy"*)');
  assert.equal(all('faith AND works'), '"faith" "works"*');
  // Lower case is a word
  assert.equal(all('this or that'), '"this" "or" "that"*');
});

test('punctuation never becomes syntax; unsearchable pieces are dropped', () => {
  assert.equal(all('"(*'), null);
  assert.equal(all(''), null);
  assert.equal(all(null), null);
  assert.equal(all('*** ^^^ ( ) : -'), null);
  assert.equal(all('rom 8:28'), '"rom" "8:28"*');
  assert.equal(all('title:grace'), '"title:grace"*');
  assert.equal(all('NEAR(a b)'), '"NEAR(a" "b)"*');
  assert.equal(all("god's (love)"), '"god\'s" "(love)"*');
  assert.equal(all('grace ('), '"grace"');
  assert.equal(all('Ἰησοῦς über café 日本'), '"Ἰησοῦς" "über" "café" "日本"*');
});

test('parseQuery exposes the structure (for the query layer)', () => {
  assert.deepEqual(fts.parseQuery('faith "new birth" OR grace -law'), {
    groups: [
      [{ text: 'faith', phrase: false, prefix: false, start: 0 }, { text: 'new birth', phrase: true, prefix: false, start: 7 }],
      [{ text: 'grace', phrase: false, prefix: false, start: 21 }],
    ],
    excludes: [{ text: 'law', phrase: false, prefix: false, start: 28 }],
  });
});

test('term and length limits', () => {
  const many = Array.from({ length: 100 }, (_, i) => `w${i}`).join(' ');
  assert.equal(fts.parseQuery(many).groups[0].length, 32);
  assert.ok(all('x'.repeat(5000)).length < 600);
});

test('markedToHtml escapes everything except the marks', () => {
  const { MARK_OPEN: o, MARK_CLOSE: c } = fts;
  assert.equal(fts.markedToHtml(`a <b>&"'${o}grace${c} <script>`),
    'a &lt;b&gt;&amp;&quot;&#39;<mark>grace</mark> &lt;script&gt;');
  assert.equal(fts.markedToHtml(null), '');
  assert.equal(fts.hasMark(`x${o}y${c}`), true);
  assert.equal(fts.hasMark('plain'), false);
  assert.equal(fts.hasMark(null), false);
});

test('BM25_SQL lists the weights in column order', () => {
  assert.equal(fts.BM25_SQL, 'bm25(sermons_fts, 10, 3, 5, 6, 2, 2, 1)');
  assert.deepEqual(fts.FTS_COLUMNS, ['title', 'summary', 'topics', 'scriptures', 'application_points', 'series', 'body']);
});

test('every expression is valid FTS5, whatever the input', { skip: skipSql }, () => {
  const db = new Database(':memory:');
  db.exec(`CREATE VIRTUAL TABLE t USING fts5(a, b, tokenize='porter unicode61', prefix='2 3');
           INSERT INTO t VALUES ('the prodigal son', 'faith without works'), ('grace', 'café über');`);
  const stmt = db.prepare('SELECT rowid FROM t WHERE t MATCH ?');
  const inputs = [
    '"(*', '"', '""', '" "', '-', '-"', '-""', 'OR', 'AND', 'NOT', 'NOT NOT', 'a OR', 'OR OR a',
    '(', ')', '*', '^', ':', 'a:b', '{a b}:c', 'NEAR(a b, 2)', 'a + b', "it's", 'a"b"c"d', '-a -b',
    '\\', '\u0000', '\u0002x\u0003', '😀 grace', 'a* b*', '"a" * "b"', 'col : grace', '-"a', 'a -',
  ];
  // Plus random punctuation soup
  const chars = '"()*^:-+{}[],.\'\\/ ORNTADab~!@#$%&=';
  let seed = 7;
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  for (let n = 0; n < 500; n++) {
    inputs.push(Array.from({ length: 1 + Math.floor(rand() * 12) }, () => chars[Math.floor(rand() * chars.length)]).join(''));
  }
  for (const input of inputs) {
    const { all: a, any: b } = fts.buildMatchQueries(input);
    for (const expr of [a, b].filter(Boolean)) {
      assert.doesNotThrow(() => stmt.all(expr), `input ${JSON.stringify(input)} -> ${expr}`);
    }
  }
  // And they find what they should
  assert.deepEqual(stmt.all(all('prodig so')).map((r) => r.rowid), [1]);
  assert.deepEqual(stmt.all(all('faith -grace')).map((r) => r.rowid), [1]);
  assert.deepEqual(stmt.all(all('cafe')).map((r) => r.rowid), [2]); // diacritics folded
  db.close();
});
