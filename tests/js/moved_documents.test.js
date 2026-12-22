'use strict';

// src/main/library/moved.js against the cases it shares with the indexer's moved_documents.py

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { cases } = require('../fixtures/moved_document_cases.json');
const { runs, likeness, storedHashes, SAME_TEXT } = require(path.resolve(__dirname, '../../src/Application/App/electron/src/main/library/moved.js'));

for (const { name, stored, document, same } of cases) {
  test(`the same sermon, edited: ${name}`, () => {
    assert.equal(likeness(runs(stored), runs(document)) >= SAME_TEXT, same);
  });
}

test('the contents a sermon is known by', () => {
  const of = (file_hash, additional_metadata) => storedHashes({ file_hash, additional_metadata });
  assert.deepEqual(of('a', '{"document_hash":"b"}'), ['a', 'b']);
  assert.deepEqual(of('a', '{"document_hash":"a"}'), ['a']);
  assert.deepEqual(of('', '{"document_hash":"b"}'), ['b']);
  assert.deepEqual([of('', null), of(null, 'not json'), of('', '[]')], [[], [], []]);
});
