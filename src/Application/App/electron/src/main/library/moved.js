'use strict';

/**
 * Whether a document is one that was moved by hand: by its contents, or by
 * its text when it was edited too. As the indexer's moved_documents.py;
 * tests/fixtures/moved_document_cases.json keeps the two in step.
 */

const fs = require('node:fs');
const crypto = require('node:crypto');

// Runs of this many words are compared, so common words alone don't match
const RUN = 4;
// Fewer runs than this say too little
const MIN_RUNS = 20;
// How much of two texts must be the same for one to be the other, edited
const SAME_TEXT = 0.6;

/** A file's contents, as the indexer hashes them */
function md5(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('md5');
    fs.createReadStream(file).on('error', reject).on('data', (chunk) => hash.update(chunk)).on('end', () => resolve(hash.digest('hex')));
  });
}

/** The contents a sermon row is known by: what was analysed, and what its document last held (additional_metadata.document_hash) */
function storedHashes({ file_hash: fileHash, additional_metadata: metadata }) {
  let documentHash = null;
  try {
    documentHash = JSON.parse(metadata)?.document_hash;
  } catch {
    // none, or from an older version
  }
  return [...new Set([fileHash, documentHash])].filter((h) => typeof h === 'string' && h);
}

/** Every run of RUN words in a text */
function runs(text) {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const found = new Set();
  for (let i = 0; i + RUN <= words.length; i += 1) found.add(words.slice(i, i + RUN).join(' '));
  return found;
}

/** How much of two texts' runs() is the same, 0 to 1; 0 when either is too short to say */
function likeness(a, b) {
  if (Math.min(a.size, b.size) < MIN_RUNS) return 0;
  let same = 0;
  for (const run of a) if (b.has(run)) same += 1;
  return (2 * same) / (a.size + b.size);
}

module.exports = { md5, storedHashes, runs, likeness, SAME_TEXT };
