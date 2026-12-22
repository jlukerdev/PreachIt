'use strict';

// The chat's tools: each a thin wrapper over the query layer
// (src/main/db/queries), {name, description, inputSchema, strict,
// handler(svc, input, ctx)}. All read-only. Ordered as a search goes,
// cheapest first: cast a wide net, see matches in context, structured
// lookups, read one sermon, check many (examine_sermons, in examine.js).
//
// runTool() is how every call runs: the input checked against the schema
// (validate.js), the database looked up fresh (OneDrive may have replaced the
// file, indexing reopens it), the handler, then the result shaped
// (shape.js: no paths, no hashes, lists capped) as compact JSON. A bad input,
// no open database or a handler error comes back as {isError: true} with a
// message Claude can act on, never as an exception.
//
// strict (grammar-constrained input) is on for every tool but the two with
// many optional filters: the API allows 24 optional parameters across all
// strict tools in a request, and those two alone would use most of them.
// Their input is still validated here.

const Q = require('../db/queries');
const { validate } = require('./validate');
const { sermonRow, capped, scrub, truncate, htmlSnippetToText, when } = require('./shape');
const { countByRole } = require('../db/queries/passage');
const { EXAMINE_TOOL } = require('./examine');

// ----- shared schema pieces

const SORT_SEARCH = ['relevance', 'newest', 'oldest'];
const SORT_LIST = ['newest', 'oldest', 'title', 'series'];
const ROLES = ['main', 'reading', 'supporting', 'mention'];

const DATE_HINT = 'YYYY, YYYY-MM or YYYY-MM-DD';

const FILTER_PROPERTIES = {
  date_from: { type: 'string', description: `Preached on or after this (${DATE_HINT})` },
  date_to: { type: 'string', description: `Preached on or before this (${DATE_HINT}; "2019" means to the end of 2019)` },
  location: { type: 'string', description: 'Where it was preached, exactly as list_locations names it' },
  series_id: { type: 'integer', description: 'Only this series (ids from list_series)' },
  include_archived: { type: 'boolean', description: 'Include archived sermons (left out by default)' },
  when: { type: 'string', enum: ['preached', 'planned'], description: 'Only sermons preached already, or only those planned for a later date (default both)' },
};

const object = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });

const PREACHED = { planned: false };

function filtersFrom(input) {
  const filters = {};
  if (input.date_from) filters.dateFrom = input.date_from.trim();
  if (input.date_to) filters.dateTo = input.date_to.trim();
  if (input.location) filters.location = input.location;
  if (input.series_id !== undefined) filters.seriesId = input.series_id;
  if (input.include_archived) filters.includeArchived = true;
  if (input.when) filters.planned = input.when === 'planned';
  return filters;
}

/** {planned: n} beside a count, when any of what it counts is planned (without it, Claude takes them all for preached) */
const plannedCount = (planned) => (planned ? { planned } : {});
/** The same for a whole result's rows */
const plannedIn = (rows) => plannedCount(rows.filter((r) => r.planned).length);

const clamp = (value, min, max, fallback) =>
  (Number.isInteger(value) ? Math.min(max, Math.max(min, value)) : fallback);

/** A book of the Bible by name or abbreviation ("1 Pet", "Psalms") → its id */
function bookId(svc, name) {
  const parsed = Q.parseScripture(svc, name);
  const ref = parsed.refs[0];
  if (!ref) throw new Error(`“${name}” isn’t a book of the Bible`);
  return { id: ref.bookId, name: ref.book };
}

const ALIAS_SQL = 'SELECT t.name FROM topic_aliases a JOIN topics t ON t.id = a.topic_id WHERE a.alias = :name AND NOT EXISTS (SELECT 1 FROM topics WHERE name = :name)';

/** Topic names as Claude gave them, an old or alternative name (an alias) replaced by its topics' */
function topicNames(svc, names) {
  const out = [];
  for (const raw of names) {
    const name = raw.trim();
    if (!name) continue;
    const aliased = svc.statement(ALIAS_SQL).all({ name }).map((r) => r.name);
    for (const n of aliased.length ? aliased : [name]) if (!out.includes(n)) out.push(n);
  }
  return out;
}

const TOPIC_EXISTS_SQL = 'SELECT name FROM topics WHERE name = :name';

/**
 * topicNames(), keeping only names of topics that exist; none is an error
 * (as a filter it would match nothing, and say nothing about why)
 */
function knownTopics(svc, names) {
  const found = topicNames(svc, names).filter((name) => svc.statement(TOPIC_EXISTS_SQL).get({ name }));
  if (!found.length) {
    throw new Error(`No topic is called ${names.map((n) => `“${n.trim()}”`).join(' or ')}: list_topics has the names`);
  }
  return found;
}

const summariesFor = (svc, rows) => Q.sermonSummaries(svc, rows.map((r) => r.id));

// ----- the tools

const TOOLS = [
  {
    name: 'search_sermons',
    description:
      'Search the whole library: the first step for almost any question. Matches words in titles, summaries, topics, '
      + 'scripture, application points, series names and the full sermon text. A query that starts with a Bible '
      + 'reference ("Romans 8 suffering") also finds sermons citing that passage, narrowed by the words after it. '
      + 'Words are ANDed; "quoted phrases" and -excluded words work; when no sermon has every word it falls back to '
      + 'any word (text.mode "any"). It matches words, not meaning: try synonyms and related words when a search '
      + 'comes back thin. Returns ranked sermons with date, location, series, main texts, topics and a summary.',
    strict: false,
    inputSchema: object({
      query: { type: 'string', description: 'Words, phrases and/or a leading Bible reference' },
      ...FILTER_PROPERTIES,
      sort: { type: 'string', enum: SORT_SEARCH, description: 'Default relevance' },
      limit: { type: 'integer', description: 'Sermons to return per section, 1–50 (default 20)' },
    }, ['query']),
    handler(svc, input) {
      const limit = clamp(input.limit, 1, 50, 20);
      const result = Q.searchUnified(svc, { q: input.query, filters: filtersFrom(input), sort: input.sort, limit });
      const passageHits = result.passage ? capped(result.passage.hits, limit) : null;
      const rows = [...(passageHits ? passageHits.items : []), ...result.text.hits];
      const summaries = summariesFor(svc, rows);
      const out = { read_as: { passage: result.query.passage, words: result.query.text || null } };
      if (result.passage) {
        out.passage = {
          display: result.passage.display,
          total: result.passage.total,
          ...plannedIn(result.passage.hits),
          truncated: passageHits.truncated,
          narrowed_by_words: result.passage.textFilter,
          sermons: passageHits.items.map((h) => ({
            ...sermonRow(h, summaries),
            role: h.role,
            cites: h.matches.slice(0, 3).map((m) => m.ref),
          })),
        };
      }
      if (result.query.text) {
        out.text = {
          total: result.text.total,
          ...plannedCount(result.text.plannedCount),
          truncated: result.text.total > result.text.hits.length,
          mode: result.text.mode,
          did_you_mean: result.text.suggestion,
          sermons: result.text.hits.map((h) => ({
            ...sermonRow(h, summaries),
            matched_in: h.matchedIn,
            snippet: htmlSnippetToText(h.snippet),
          })),
        };
      }
      if (result.entities.topics.length) out.matching_topics = result.entities.topics.map((t) => ({ name: t.name, sermons: t.count, ...plannedCount(t.plannedCount) }));
      if (result.entities.series.length) out.matching_series = result.entities.series.map((s) => ({ id: s.id, name: s.name, sermons: s.count, ...plannedCount(s.plannedCount) }));
      return out;
    },
  },
  {
    name: 'search_snippets',
    description:
      'See where words occur in the sermon text: a few sentences around each match, the matched words between « and ». '
      + 'Use it to check how a word is used before reading whole sermons, or narrow it to sermons you already found '
      + '(sermon_ids). Same query rules as search_sermons (no Bible reference part).',
    strict: true,
    inputSchema: object({
      query: { type: 'string', description: 'Words or "phrases" to find' },
      sermon_ids: { type: 'array', items: { type: 'integer' }, description: 'Only these sermons (archived ones included)' },
      limit: { type: 'integer', description: 'Snippets to return, 1–50 (default 10)' },
    }, ['query']),
    handler(svc, input) {
      const result = Q.searchSnippets(svc, {
        q: input.query, sermonIds: input.sermon_ids, limit: clamp(input.limit, 1, 50, 10),
      });
      return {
        total: result.total,
        ...plannedCount(result.plannedCount),
        truncated: result.truncated,
        mode: result.mode,
        snippets: result.hits.map((h) => ({
          id: h.id, title: h.title, date: when(h.date, h.year), ...(h.archived ? { archived: true } : {}), ...(h.planned ? { planned: true } : {}),
          ...(h.inBody ? {} : { from: 'title, summary or topics' }), snippet: h.snippet,
        })),
      };
    },
  },
  {
    name: 'sermons_on_passage',
    description:
      'Sermons citing a Bible passage (any overlap: "John 3" finds a sermon on John 3:16). Each comes with its role '
      + 'for the passage: main (preached from it), reading, supporting or mention, and the citations that matched. '
      + 'More precise than search_sermons for scripture questions.',
    strict: true,
    inputSchema: object({
      reference: { type: 'string', description: 'A passage: "Romans 8", "Ps 23:1-4", "1 Peter 3:18-22; 4"' },
      roles: { type: 'array', items: { type: 'string', enum: ROLES }, description: 'Only these roles (default all)' },
      include_archived: { type: 'boolean', description: 'Include archived sermons' },
    }, ['reference']),
    handler(svc, input) {
      const result = Q.scripturePassage(svc, { q: input.reference, filters: filtersFrom(input) });
      if (!result.refs.length) throw new Error(result.error || `Couldn’t read “${input.reference}” as a Bible passage`);
      const roles = input.roles && input.roles.length ? new Set(input.roles) : null;
      const hits = roles ? result.hits.filter((h) => roles.has(h.role)) : result.hits;
      const list = capped(hits, 60);
      const summaries = summariesFor(svc, list.items);
      return {
        passage: result.display,
        total: list.total,
        truncated: list.truncated,
        ...plannedIn(hits),
        by_role: result.byRole,
        ...(result.hits.some((h) => h.planned) ? { planned_by_role: countByRole(result.hits.filter((h) => h.planned)) } : {}),
        sermons: list.items.map((h) => ({
          ...sermonRow(h, summaries),
          role: h.role,
          cites: h.matches.slice(0, 3).map((m) => ({ ref: m.ref, role: m.role, ...(m.context ? { context: truncate(m.context, 200) } : {}) })),
        })),
      };
    },
  },
  {
    name: 'list_topics',
    description:
      'The library’s topic vocabulary, in its groups, with how many sermons have each topic. Use it to find the '
      + 'topic names browse_topics takes.',
    strict: true,
    inputSchema: object({}),
    handler(svc) {
      const vocabulary = Q.listTopics(svc);
      const every = (v) => [...v.groups.flatMap((g) => g.topics), ...v.ungrouped];
      const planned = new Map(every(Q.listTopics(svc, { filters: { planned: true } })).map((t) => [t.id, t.count]));
      const topic = (t) => ({ name: t.name, sermons: t.count, ...plannedCount(planned.get(t.id)) });
      const used = (list) => list.filter((t) => t.count > 0);
      const all = [...vocabulary.groups.flatMap((g) => used(g.topics)), ...used(vocabulary.ungrouped)];
      const cap = 400;
      let left = cap;
      const take = (list) => {
        const items = list.slice(0, Math.max(0, left));
        left -= items.length;
        return items.map(topic);
      };
      return {
        curated: vocabulary.curated,
        topics: all.length,
        truncated: all.length > cap,
        groups: vocabulary.groups.map((g) => ({ name: g.name, topics: take(used(g.topics)) })).filter((g) => g.topics.length),
        ungrouped: take(used(vocabulary.ungrouped)),
      };
    },
  },
  {
    name: 'browse_topics',
    description:
      'Sermons tagged with topics (names from list_topics, case doesn’t matter): match "all" (default) needs every '
      + 'topic, "any" one of them. Topics are tags chosen when indexing, so they find sermons about a subject even '
      + 'when the words differ.',
    strict: true,
    inputSchema: object({
      topics: { type: 'array', items: { type: 'string' }, description: 'Topic names' },
      match: { type: 'string', enum: ['all', 'any'] },
      limit: { type: 'integer', description: 'Sermons to return, 1–200 (default 50)' },
    }, ['topics']),
    handler(svc, input) {
      const names = topicNames(svc, input.topics);
      if (!names.length) throw new Error('Give at least one topic name (list_topics has them)');
      const result = Q.browseTopics(svc, { topics: names, match: input.match, sort: 'newest' });
      // No name found would mean no narrowing at all: every sermon in the library
      if (!result.selected.length) {
        throw new Error(`No topic is called ${result.missing.map((n) => `“${n}”`).join(' or ')}: list_topics has the names`);
      }
      const list = capped(result.hits, clamp(input.limit, 1, 200, 50));
      const summaries = summariesFor(svc, list.items);
      return {
        topics: result.selected.map((t) => t.name),
        not_topics: result.missing,
        match: result.match,
        total: result.total,
        ...plannedIn(result.hits),
        truncated: list.truncated,
        sermons: list.items.map((r) => sermonRow(r, summaries)),
      };
    },
  },
  {
    name: 'list_sermons',
    description:
      'List sermons by when, where, series, topic or book, without searching words: for questions like '
      + '"what did I preach at Riverside in 2019" or "every sermon from Mark". Newest first unless sorted otherwise.',
    strict: false,
    inputSchema: object({
      ...FILTER_PROPERTIES,
      topic: { type: 'string', description: 'Has this topic' },
      book: { type: 'string', description: 'Cites this book of the Bible (any role)' },
      sort: { type: 'string', enum: SORT_LIST, description: 'Default newest; series: by series, then part' },
      limit: { type: 'integer', description: 'Sermons to return, 1–200 (default 50)' },
    }),
    handler(svc, input) {
      const filters = filtersFrom(input);
      if (input.topic) {
        filters.topic = knownTopics(svc, [input.topic]);
        filters.topicMatch = 'any';
      }
      if (input.book) filters.bookId = bookId(svc, input.book).id;
      const rows = Q.listSermons(svc, { filters, sort: input.sort });
      const list = capped(rows, clamp(input.limit, 1, 200, 50));
      const summaries = summariesFor(svc, list.items);
      return { total: list.total, ...plannedIn(rows), truncated: list.truncated, sermons: list.items.map((r) => sermonRow(r, summaries)) };
    },
  },
  {
    name: 'scripture_coverage',
    description:
      'What has and hasn’t been preached. No book: every book of the Bible with how many sermons cite it and how '
      + 'many preach from it (main). A book: the same per chapter, with the chapters never cited. A book and a '
      + 'chapter: per verse. Planned sermons aren’t counted.',
    strict: true,
    inputSchema: object({
      book: { type: 'string', description: 'A book name or abbreviation' },
      chapter: { type: 'integer', description: 'A chapter of that book' },
    }),
    handler(svc, input) {
      if (!input.book) {
        if (input.chapter !== undefined) throw new Error('Give a book with the chapter');
        return {
          books: Q.bookStats(svc, { filters: PREACHED }).map((b) => ({ book: b.name, testament: b.testament, chapters: b.chapterCount, sermons: b.sermonCount, preached_from: b.mainCount })),
        };
      }
      const book = bookId(svc, input.book);
      if (input.chapter === undefined) {
        const stats = Q.chapterStats(svc, book.id, { filters: PREACHED });
        return {
          book: stats.book.name,
          sermons: stats.book.sermonCount,
          preached_from: stats.book.mainCount,
          chapters: stats.chapters.map((c) => ({ chapter: c.chapter, sermons: c.sermonCount, preached_from: c.mainCount })),
          never_cited: stats.chapters.filter((c) => c.sermonCount === 0).map((c) => c.chapter),
        };
      }
      const stats = Q.verseStats(svc, book.id, input.chapter, { filters: PREACHED });
      return {
        book: stats.book.name,
        chapter: stats.chapter,
        whole_chapter_sermons: stats.wholeChapter,
        verses: stats.verses.map((v) => ({ verse: v.verse, sermons: v.sermonCount, preached_from: v.mainCount })),
        never_cited: stats.verses.filter((v) => v.sermonCount === 0).map((v) => v.verse),
      };
    },
  },
  {
    name: 'list_series',
    description: 'Every sermon series: id, name, how many sermons, the years it ran, its description.',
    strict: true,
    inputSchema: object({}),
    handler(svc) {
      const list = capped(Q.listSeries(svc), 300);
      return {
        total: list.total,
        truncated: list.truncated,
        series: list.items.map((s) => ({
          id: s.id, name: s.name, sermons: s.sermonCount, ...plannedCount(s.plannedCount),
          years: s.firstYear ? (s.firstYear === s.lastYear ? String(s.firstYear) : `${s.firstYear}–${s.lastYear}`) : null,
          ...(s.description ? { description: truncate(s.description, 200) } : {}),
        })),
      };
    },
  },
  {
    name: 'list_locations',
    description: 'Every place sermons were preached, with how many and when last.',
    strict: true,
    inputSchema: object({}),
    handler(svc) {
      const list = capped(Q.listLocations(svc), 300);
      return {
        total: list.total,
        truncated: list.truncated,
        locations: list.items.map((l) => ({ name: l.name, sermons: l.count, ...plannedCount(l.plannedCount), last_preached: l.lastPreached })),
      };
    },
  },
  {
    name: 'library_overview',
    description: 'The library in numbers, counting preached sermons: sermons, series, places, sermons per year, the most recent sermons; and what is planned next.',
    strict: true,
    inputSchema: object({}),
    handler(svc) {
      const stats = Q.overviewStats(svc);
      return {
        totals: {
          sermons: stats.totals.sermons,
          archived: stats.totals.archived,
          series: stats.totals.series,
          locations: stats.totals.locations,
          books_cited: stats.totals.booksPreached,
          books_preached_from: stats.totals.booksWithMainText,
        },
        per_year: stats.perYear,
        undated: stats.undated,
        recent: stats.recent.map((r) => sermonRow(r)),
        ...(stats.planned.sermons ? { planned: stats.planned.sermons, upcoming: stats.upcoming.map((r) => sermonRow(r)) } : {}),
        last_indexed: stats.lastIndexed ?? null,
      };
    },
  },
  {
    name: 'get_sermon',
    description:
      'One sermon in full detail: summary, every scripture citation with its role and why it was cited, topics, '
      + 'application points, its series (with the other parts), and how long its text is. Cheaper than reading '
      + 'the text: use it first.',
    strict: true,
    inputSchema: object({ id: { type: 'integer', description: 'Sermon id' } }, ['id']),
    handler(svc, input) {
      const d = Q.getSermonDetail(svc, input.id);
      if (!d) throw new Error(`There is no sermon with id ${input.id}`);
      const citations = capped(d.citations, 40);
      return {
        id: d.id,
        title: d.title,
        filename: d.filename,
        date: when(d.preachedDate, d.year),
        location: d.preachedLocation,
        ...(d.archived ? { archived: true } : {}),
        ...(d.planned ? { planned: true } : {}),
        summary: d.summary,
        main_texts: d.mainTexts.map((c) => c.reference),
        citations: citations.items.map((c) => ({ reference: c.reference, role: c.role, ...(c.context ? { context: c.context } : {}) })),
        ...(citations.truncated ? { citations_total: citations.total } : {}),
        topics: d.topics,
        application_points: d.applicationPoints,
        ...(d.tone && d.tone.length ? { tone: d.tone } : {}),
        series: d.series ? {
          id: d.series.id,
          name: d.series.name,
          part: d.series.position,
          of: d.series.count,
          sermons: d.series.sermons.slice(0, 40).map((s) => ({
            id: s.id, title: s.title, date: when(s.preachedDate, s.year),
            ...(s.archived ? { archived: true } : {}), ...(s.planned ? { planned: true } : {}), ...(s.current ? { this: true } : {}),
          })),
        } : null,
        text_chars: Q.sermonTextLength(svc, input.id),
      };
    },
  },
  {
    name: 'get_sermon_text',
    description:
      'Read a sermon’s full text, a page at a time (about 12 000 characters; next_offset is where the next page '
      + 'starts, null at the end). The most expensive tool: read only the sermons that matter, and quote from here.',
    strict: true,
    inputSchema: object({
      id: { type: 'integer', description: 'Sermon id' },
      offset: { type: 'integer', description: 'Where to start (a next_offset); default 0' },
      max_chars: { type: 'integer', description: 'Page size, 1000–30000 (default 12000)' },
    }, ['id']),
    handler(svc, input) {
      const page = Q.sermonText(svc, input.id, { offset: input.offset, maxChars: clamp(input.max_chars, 1000, 30000, 12000) });
      if (!page) throw new Error(`There is no sermon with id ${input.id}`);
      return {
        id: page.id,
        title: page.title,
        date: when(page.date, page.year),
        ...(page.archived ? { archived: true } : {}),
        ...(page.planned ? { planned: true } : {}),
        ...(page.hasText ? {} : { note: 'No text was extracted from this sermon’s document.' }),
        offset: page.offset,
        next_offset: page.nextOffset,
        total_chars: page.totalChars,
        text: page.text,
      };
    },
  },
  // Last: the most expensive way to look, after the searches have found candidates
  EXAMINE_TOOL,
];

const BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));

/** A tool as the API takes it: {name, description, input_schema, strict} */
function toolDefinition(tool) {
  return { name: tool.name, description: tool.description, input_schema: tool.inputSchema, ...(tool.strict ? { strict: true } : {}) };
}

/**
 * Run one tool call.
 * @param {object} tool        an entry of TOOLS (or the examine tool)
 * @param {unknown} input      what Claude sent
 * @param {object} deps
 * @param {() => any} deps.database  the open DatabaseService after checking the file, or null
 * @param {object} [deps.ctx]  passed to the handler (examine_sermons: client, signal, progress)
 * @returns {Promise<{content: string, isError: boolean, data?: any}>}
 */
async function runTool(tool, input, { database, ctx = {} }) {
  const checked = validate(tool.inputSchema, input ?? {});
  if (!checked.ok) return { content: `Invalid input: ${checked.error}`, isError: true };
  let svc;
  try {
    svc = database();
  } catch (error) {
    return { content: `The library database can’t be read: ${error.message}`, isError: true };
  }
  if (!svc || !svc.isConnected()) return { content: 'No library database is open', isError: true };
  const schema = svc.getSchemaStatus();
  if (schema.needsUpgrade) return { content: 'The library database needs an upgrade before it can be read (the user can do this in the app)', isError: true };
  if (schema.newerThanApp) return { content: 'The library database was made by a newer version of Preach It', isError: true };
  try {
    const data = scrub(await tool.handler(svc, checked.value, ctx));
    return { content: JSON.stringify(data), isError: false, data };
  } catch (error) {
    if (ctx.signal && ctx.signal.aborted) throw error;
    return { content: error.message || 'The tool failed', isError: true };
  }
}

module.exports = { TOOLS, BY_NAME, toolDefinition, runTool, filtersFrom };
