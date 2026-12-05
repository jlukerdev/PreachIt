'use strict';

/**
 * Scripture reference parser (JavaScript port).
 *
 * Mirrors src/Application/Indexer/scripture_parser.py; both are tested against
 * tests/fixtures/scripture_cases.json, so keep them in step. See the Python
 * module docstring for the grammar.
 *
 * Book data is injected: from bible_books.json in tests, from the
 * bible_books / book_aliases tables at runtime.
 *
 * @example
 *   const { createParser } = require('./scripture');
 *   const parser = createParser({ books });
 *   parser.parse('Rom 8:1-4; 12:1');           // { refs: [...2 refs], error: null }
 *   parser.findReferencePrefix('rom 8 hope');  // { refs: [Romans 8], rest: 'hope', error: null }
 */

const BOOK_FACTOR = 1000000;
const CHAPTER_FACTOR = 1000;

/**
 * @typedef {Object} BookInput
 * @property {number} id
 * @property {string} [name]
 * @property {string} [book_name]          DB column name, accepted as an alternative to `name`
 * @property {number} [chapter_count]
 * @property {number[]|string} [verse_counts]  array or JSON text
 * @property {string[]} [aliases]
 * @property {string} [display_singular]   e.g. "Psalm" for a single psalm
 *
 * @typedef {Object} Book
 * @property {number} id
 * @property {string} name
 * @property {string|null} testament
 * @property {number} chapter_count
 * @property {number[]|null} verse_counts
 * @property {string|null} display_singular
 *
 * @typedef {Object} ScriptureRef
 * @property {number} book_id
 * @property {string} book
 * @property {number} chapter_start
 * @property {number} verse_start
 * @property {number} chapter_end
 * @property {number} verse_end
 * @property {number} start_idx   book_id*1e6 + chapter*1e3 + verse
 * @property {number} end_idx
 * @property {string} display
 * @property {number|null} start_ord   1-based verse number across the canon (Genesis 1:1 = 1)
 * @property {number|null} end_ord     null without verse counts for the full canon
 *
 * @typedef {{refs: ScriptureRef[], error: string|null}} ParseResult
 * @typedef {{refs: ScriptureRef[], rest: string, error: string|null}} PrefixResult
 *
 * @typedef {Object} ScriptureParser
 * @property {(text: string) => ParseResult} parse
 * @property {(text: string) => PrefixResult} findReferencePrefix
 * @property {(name: string) => Book|null} lookupBook
 * @property {Map<number, Book>} books
 */

class ScriptureParseError extends Error {}

const DASHES = /[‐‑‒–—―−﹘﹣－]/g;

// Whitespace, spelled out so JS and Python agree: Python's str.isspace() plus
// U+FEFF (BOM). JS's \s alone misses \x1c-\x1f and U+0085. Same list in
// scripture_parser.py (_WS_CHARS).
const WS_CHARS = '\\t-\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000\\ufeff';
const WS = new RegExp(`[${WS_CHARS}]`, 'g');
const WS_RUN = new RegExp(`[${WS_CHARS}]+`, 'g');
const WS_EDGES = new RegExp(`^[${WS_CHARS}]+|[${WS_CHARS}]+$`, 'g');
const REST_LEAD = new RegExp(`^[${WS_CHARS},;:.\\-]+`);

/** Trim the whitespace in WS_CHARS from both ends. @param {string} text */
function strip(text) {
  return text.replace(WS_EDGES, '');
}

/** @param {string} text */
function asciiLower(text) {
  return text.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/**
 * Normalise a book name or alias for lookup: ASCII lower-case, dots removed,
 * whitespace collapsed, and the space after a leading Arabic numeral removed
 * ("1 Cor." -> "1cor"; "I Cor" -> "i cor").
 * @param {string} text
 */
function normalizeAlias(text) {
  let s = asciiLower(String(text)).replace(/\./g, ' ');
  s = strip(s.replace(WS_RUN, ' '));
  return s.replace(/^([0-9]) +(?=[a-z])/, '$1');
}

/**
 * Length-preserving normalisation so positions map back to the input.
 * @param {string} text
 */
function prepare(text) {
  return asciiLower(text.replace(DASHES, '-'))
    .replace(WS, ' ')
    .replace(/(?<=[a-z])\./g, ' ');
}

// Token patterns, applied at a position (sticky); all allow leading spaces.
const NUM = / *([0-9]+)(?:[abc](?![a-z]))?/y;
const COLON = / *(?::|\.(?= *[0-9])) *(?=[0-9])/y;
const CV_SEP = / *(?::|\.(?= *[0-9])|(?:vv|vss|vs|v|ver|verses|verse)(?![a-z])) *(?=[0-9])/y;
const VERSE_MARK = / *(?:vv|vss|vs|v|ver|verses|verse)(?![a-z]) *(?=[0-9])/y;
const CHAPTER_MARK = / *(?:chapters|chapter|chap|chs|ch)(?![a-z]) *(?=[0-9])/y;
const DASH = / *-(?= *[0-9])/y;
const FF = / *(ff|f)(?![a-z])/y;
const LIST_SEP = / *([,;])/y;
const TRAILING = /[ .,;:-]+$/; // applied after prepare()

/**
 * @param {RegExp} re sticky regex
 * @param {string} s
 * @param {number} pos
 * @returns {{m: RegExpExecArray, end: number}|null}
 */
function matchAt(re, s, pos) {
  re.lastIndex = pos;
  const m = re.exec(s);
  return m ? { m, end: re.lastIndex } : null;
}

const isLetter = (c) => c >= 'a' && c <= 'z';
const isDigit = (c) => c >= '0' && c <= '9';

/** @param {BookInput} raw @returns {Book} */
function coerceBook(raw) {
  let counts = raw.verse_counts;
  if (typeof counts === 'string') counts = JSON.parse(counts);
  const name = raw.name || raw.book_name;
  const chapterCount = raw.chapter_count || (counts ? counts.length : null);
  if (!name || !chapterCount) {
    throw new Error(`Book entry needs a name and chapter_count: ${JSON.stringify(raw)}`);
  }
  return {
    id: Number(raw.id),
    name,
    testament: raw.testament || null,
    chapter_count: Number(chapterCount),
    verse_counts: counts && counts.length ? counts.slice() : null,
    display_singular: raw.display_singular || null,
  };
}

/** @param {Book} book @param {number} chapter */
/**
 * Verses before each chapter, counted across the canon, per book id; null
 * unless the books are ids 1..N, all with verse counts.
 * @param {Map<number, Book>} bookMap
 * @returns {Map<number, number[]>|null}
 */
function computeChapterOffsets(bookMap) {
  const ids = [...bookMap.keys()].sort((a, b) => a - b);
  if (ids.some((id, i) => id !== i + 1) || ids.some((id) => !bookMap.get(id).verse_counts)) return null;
  const offsets = new Map();
  let total = 0;
  for (const id of ids) {
    const starts = [];
    for (const count of bookMap.get(id).verse_counts) {
      starts.push(total);
      total += count;
    }
    offsets.set(id, starts);
  }
  return offsets;
}

function lastVerse(book, chapter) {
  return book.verse_counts ? book.verse_counts[chapter - 1] : 999;
}

/**
 * Canonical display string: whole book -> "Philemon"; whole chapter(s) ->
 * "Romans 8" / "Romans 8-9"; otherwise "Romans 8:1-4" / "Acts 3:1-4:16".
 * @param {Book} book
 */
function formatReference(book, c1, v1, c2, v2) {
  const name = c1 === c2 && book.display_singular ? book.display_singular : book.name;
  const wholeChapters = v1 === 1 && v2 === lastVerse(book, c2);
  if (wholeChapters && c1 === 1 && c2 === book.chapter_count) return book.name;
  if (wholeChapters) return c1 === c2 ? `${name} ${c1}` : `${name} ${c1}-${c2}`;
  if (c1 === c2) return v1 === v2 ? `${name} ${c1}:${v1}` : `${name} ${c1}:${v1}-${v2}`;
  return `${name} ${c1}:${v1}-${c2}:${v2}`;
}

/** @param {string} s @param {number} pos */
function atListEnd(s, pos) {
  const rest = s.slice(pos).replace(/^ +/, '');
  return rest === '' || rest[0] === ',' || rest[0] === ';';
}

/** List context: current book, chapter and level ("chapter" | "verse"). */
function newCtx(book) {
  return book.chapter_count === 1
    ? { book, chapter: 1, level: 'verse' }
    : { book, chapter: null, level: 'chapter' };
}

/**
 * Build a parser from book data.
 * @param {{books: BookInput[], aliases?: Array<{alias: string, book_id: number}|[string, number]>}} options
 *   `books` shaped like bible_books.json (or bible_books rows); `aliases` extra
 *   rows, e.g. from the book_aliases table.
 * @returns {ScriptureParser}
 */
function createParser({ books, aliases = [] }) {
  /** @type {Map<number, Book>} */
  const bookMap = new Map();
  /** @type {Map<string, number>} */
  const aliasMap = new Map();

  function addAlias(alias, bookId) {
    const key = normalizeAlias(alias);
    if (!key) return;
    if (!bookMap.has(bookId)) throw new Error(`Alias "${alias}" refers to unknown book id ${bookId}`);
    const existing = aliasMap.get(key);
    if (existing !== undefined && existing !== bookId) {
      throw new Error(
        `Alias "${alias}" maps to both ${bookMap.get(existing).name} and ${bookMap.get(bookId).name}`
      );
    }
    aliasMap.set(key, bookId);
  }

  for (const raw of books) {
    const book = coerceBook(raw);
    bookMap.set(book.id, book);
    for (const name of [book.name, ...(raw.aliases || [])]) addAlias(name, book.id);
  }
  for (const row of aliases || []) {
    if (Array.isArray(row)) addAlias(row[0], Number(row[1]));
    else addAlias(row.alias, Number(row.book_id));
  }
  const chapterOffsets = computeChapterOffsets(bookMap);

  /** 1-based verse number across the canon, or null (see computeChapterOffsets). */
  function verseOrd(bookId, chapter, verse) {
    return chapterOffsets ? chapterOffsets.get(bookId)[chapter - 1] + verse : null;
  }

  // -- validation and construction ------------------------------------------

  function checkChapter(book, chapter) {
    if (chapter < 1 || chapter > book.chapter_count) {
      const plural = book.chapter_count === 1 ? '' : 's';
      throw new ScriptureParseError(
        `${book.name} has ${book.chapter_count} chapter${plural} (got ${chapter})`
      );
    }
  }

  function checkVerse(book, chapter, verse) {
    const last = lastVerse(book, chapter);
    if (verse < 1 || verse > last) {
      throw new ScriptureParseError(`${book.name} ${chapter} has ${last} verses (got ${verse})`);
    }
  }

  /** @returns {ScriptureRef} */
  function makeRef(book, c1, v1, c2, v2) {
    const start = book.id * BOOK_FACTOR + c1 * CHAPTER_FACTOR + v1;
    const end = book.id * BOOK_FACTOR + c2 * CHAPTER_FACTOR + v2;
    if (end < start) throw new ScriptureParseError('Range ends before it starts');
    return {
      book_id: book.id,
      book: book.name,
      chapter_start: c1,
      verse_start: v1,
      chapter_end: c2,
      verse_end: v2,
      start_idx: start,
      end_idx: end,
      display: formatReference(book, c1, v1, c2, v2),
      start_ord: verseOrd(book.id, c1, v1),
      end_ord: verseOrd(book.id, c2, v2),
    };
  }

  function wholeBook(book) {
    const lastCh = book.chapter_count;
    return makeRef(book, 1, 1, lastCh, lastVerse(book, lastCh));
  }

  // -- grammar ---------------------------------------------------------------

  /** Longest alias match starting at pos (after spaces): [book|null, endPos]. */
  function matchBook(s, pos) {
    const n = s.length;
    let start = pos;
    while (start < n && s[start] === ' ') start++;
    let i = start;
    while (i < n && isDigit(s[i]) && i - start < 1) i++;
    if (i < n && s[i] === ' ' && i > start) {
      while (i < n && s[i] === ' ') i++;
    }
    if (i >= n || !isLetter(s[i])) return [null, pos];
    const ends = [];
    while (i < n && (isLetter(s[i]) || s[i] === ' ') && i - start < 40) {
      if (isLetter(s[i]) && (i + 1 === n || !isLetter(s[i + 1]))) ends.push(i + 1);
      i++;
    }
    for (let k = ends.length - 1; k >= 0; k--) {
      const bookId = aliasMap.get(normalizeAlias(s.slice(start, ends[k])));
      if (bookId !== undefined) return [bookMap.get(bookId), ends[k]];
    }
    return [null, pos];
  }

  function parseList(s, pos, prefixMode) {
    const [book, pos2] = matchBook(s, pos);
    if (!book) return [[], pos];
    const refs = [];
    let ctx = newCtx(book);
    pos = pos2;
    const item = parseItem(s, pos, ctx, null);
    if (!item) {
      // Bare book name.
      if (prefixMode && !atListEnd(s, pos)) return [[], 0];
      refs.push(wholeBook(book));
    } else {
      refs.push(item[0]);
      pos = item[1];
    }

    for (;;) {
      const sep = matchAt(LIST_SEP, s, pos);
      if (!sep) break;
      let step;
      try {
        step = parseListItem(s, sep.end, sep.m[1], ctx, prefixMode);
      } catch (err) {
        if (prefixMode && err instanceof ScriptureParseError) break;
        throw err;
      }
      if (!step) break;
      refs.push(step[0]);
      pos = step[1];
      ctx = step[2];
    }
    return [refs, pos];
  }

  /** One item after a list separator, possibly naming a new book. */
  function parseListItem(s, pos, sep, ctx, prefixMode) {
    const [newBook, afterBook] = matchBook(s, pos);
    if (newBook) {
      const newContext = newCtx(newBook);
      const item = parseItem(s, afterBook, newContext, null);
      if (item) return [item[0], item[1], newContext];
      if (prefixMode && !atListEnd(s, afterBook)) return null;
      return [wholeBook(newBook), afterBook, newContext];
    }
    const level = sep === ';' && ctx.book.chapter_count > 1 ? 'chapter' : null;
    const item = parseItem(s, pos, ctx, level);
    return item ? [item[0], item[1], ctx] : null;
  }

  /**
   * Parse one list item at pos; null (nothing consumed) if none. `level`
   * overrides the context level. On success ctx moves to the item's end chapter.
   */
  function parseItem(s, pos, ctx, levelOverride) {
    const book = ctx.book;
    let level = levelOverride || ctx.level;
    let t = matchAt(CHAPTER_MARK, s, pos);
    if (t) {
      level = 'chapter';
      pos = t.end;
    } else {
      t = matchAt(VERSE_MARK, s, pos);
      if (t) {
        if (ctx.chapter === null) return null;
        level = 'verse';
        pos = t.end;
      }
    }

    const m = matchAt(NUM, s, pos);
    if (!m) return null;
    const n1 = Number(m.m[1]);
    pos = m.end;

    const cv = matchAt(CV_SEP, s, pos);
    if (cv) {
      const vm = matchAt(NUM, s, cv.end);
      return verseTail(s, vm.end, ctx, n1, Number(vm.m[1]));
    }

    if (level === 'verse') return verseTail(s, pos, ctx, ctx.chapter, n1);

    // Chapter level: C, C-C, C-C:V
    let cEnd = n1;
    let vEnd = null;
    const d = matchAt(DASH, s, pos);
    if (d) {
      const m2 = matchAt(NUM, s, d.end);
      cEnd = Number(m2.m[1]);
      pos = m2.end;
      const c2 = matchAt(COLON, s, pos);
      if (c2) {
        const vm = matchAt(NUM, s, c2.end);
        vEnd = Number(vm.m[1]);
        pos = vm.end;
      }
    }
    checkChapter(book, n1);
    checkChapter(book, cEnd);
    if (vEnd === null) vEnd = lastVerse(book, cEnd);
    else checkVerse(book, cEnd, vEnd);
    const ref = makeRef(book, n1, 1, cEnd, vEnd);
    ctx.chapter = cEnd;
    ctx.level = vEnd === lastVerse(book, cEnd) ? 'chapter' : 'verse';
    return [ref, pos];
  }

  /** After chapter:v1 -- optional f/ff, then -V, -C:V, -V-V... */
  function verseTail(s, pos, ctx, chapter, v1) {
    const book = ctx.book;
    checkChapter(book, chapter);
    checkVerse(book, chapter, v1);
    let cEnd = chapter;
    let vEnd = v1;
    let ff = matchAt(FF, s, pos);
    if (ff) {
      pos = ff.end;
      const last = lastVerse(book, chapter);
      vEnd = ff.m[1] === 'ff' ? last : Math.min(v1 + 1, last);
    } else {
      const d = matchAt(DASH, s, pos);
      if (d) {
        const m2 = matchAt(NUM, s, d.end);
        const n2 = Number(m2.m[1]);
        pos = m2.end;
        const cv = matchAt(COLON, s, pos);
        if (cv) {
          const vm = matchAt(NUM, s, cv.end);
          cEnd = n2;
          vEnd = Number(vm.m[1]);
          pos = vm.end;
        } else {
          vEnd = n2;
          // "22-24-25": treat as 22-25.
          for (;;) {
            const d2 = matchAt(DASH, s, pos);
            if (!d2) break;
            const m3 = matchAt(NUM, s, d2.end);
            vEnd = Number(m3.m[1]);
            pos = m3.end;
          }
        }
        checkChapter(book, cEnd);
        ff = matchAt(FF, s, pos);
        if (ff) {
          pos = ff.end;
          if (ff.m[1] === 'ff') vEnd = lastVerse(book, cEnd);
        }
      }
      checkChapter(book, cEnd);
      checkVerse(book, cEnd, vEnd);
    }
    const ref = makeRef(book, chapter, v1, cEnd, vEnd);
    ctx.chapter = cEnd;
    ctx.level = 'verse';
    return [ref, pos];
  }

  // -- public API ------------------------------------------------------------

  /** @param {string} name @returns {Book|null} */
  function lookupBook(name) {
    const bookId = aliasMap.get(normalizeAlias(name));
    return bookId === undefined ? null : bookMap.get(bookId);
  }

  /** Parse a whole string as one or more references. @returns {ParseResult} */
  function parse(text) {
    if (text === null || text === undefined || !strip(String(text))) {
      return { refs: [], error: 'Empty reference' };
    }
    const shown = strip(String(text));
    let s = prepare(String(text)).replace(/^ +| +$/g, '').replace(/^[()[\]]+|[()[\]]+$/g, '');
    s = s.replace(TRAILING, '');
    let refs;
    let pos;
    try {
      [refs, pos] = parseList(s, 0, false);
    } catch (err) {
      if (err instanceof ScriptureParseError) return { refs: [], error: err.message };
      throw err;
    }
    if (!refs.length) return { refs: [], error: `No book name recognised in "${shown}"` };
    const left = s.slice(pos).replace(/^ +| +$/g, '');
    if (left) return { refs: [], error: `Unexpected text "${left}" in "${shown}"` };
    return { refs, error: null };
  }

  /**
   * Parse the references at the start of a search query.
   * "rom 8 suffering" -> Romans 8, rest "suffering". A bare book name only
   * counts when nothing but the name (or a list separator) follows it, so
   * "james" is James but "job loss" and "acts of kindness" are plain text.
   * @returns {PrefixResult}
   */
  function findReferencePrefix(text) {
    const original = text === null || text === undefined ? '' : String(text);
    const trimmed = strip(original);
    const s = prepare(original);
    let refs;
    let pos;
    try {
      [refs, pos] = parseList(s, 0, true);
    } catch (err) {
      if (err instanceof ScriptureParseError) return { refs: [], rest: trimmed, error: err.message };
      throw err;
    }
    if (!refs.length) return { refs: [], rest: trimmed, error: null };
    const rest = strip(original.slice(pos).replace(REST_LEAD, ''));
    return { refs, rest, error: null };
  }

  return { parse, findReferencePrefix, lookupBook, books: bookMap };
}

module.exports = {
  createParser,
  normalizeAlias,
  formatReference,
  BOOK_FACTOR,
  CHAPTER_FACTOR,
};
