'use strict';

// "Every count equals the number of results its click returns", checked for
// every count the query layer hands out. Shared by tests/js/queries.test.js
// (fixture DB) and tests/acceptance/phase1.js (copy of the real library).

/**
 * @param {*} Q    src/main/db/queries
 * @param {*} svc  open DatabaseService
 * @param {{filters?: object, queries?: string[]}} [options]
 *   filters: applied to every count and its click; queries: searchUnified
 *   inputs whose facets and entity chips are checked
 * @returns {{checks: number, mismatches: string[]}}
 */
function checkCountsMatchClicks(Q, svc, { filters = {}, queries = [] } = {}) {
  let checks = 0;
  const mismatches = [];
  const expect = (label, count, clicked) => {
    checks += 1;
    if (count !== clicked) mismatches.push(`${label}: count ${count}, click returns ${clicked}`);
  };
  const listed = (extra) => Q.listSermons(svc, { filters: { ...filters, ...extra } }).length;

  // Book grid and chapter strips vs the passage page
  for (const book of Q.bookStats(svc, { filters })) {
    const page = Q.scripturePassage(svc, { bookId: book.id, filters });
    expect(`book ${book.name}`, book.sermonCount, page.total);
    expect(`book ${book.name} main`, book.mainCount, page.byRole.main);
    expect(`book ${book.name} vs book filter`, book.sermonCount, listed({ bookId: book.id }));
    if (book.sermonCount === 0) continue;
    for (const ch of Q.chapterStats(svc, book.id, { filters }).chapters) {
      const chapter = Q.scripturePassage(svc, { bookId: book.id, chapter: ch.chapter, filters });
      expect(`${book.name} ${ch.chapter}`, ch.sermonCount, chapter.total);
      expect(`${book.name} ${ch.chapter} main`, ch.mainCount, chapter.byRole.main);
      if (ch.sermonCount === 0) continue;
      // Verse ribbon vs the passage page for one verse
      const base = book.id * 1e6 + ch.chapter * 1e3;
      for (const v of Q.verseStats(svc, book.id, ch.chapter, { filters }).verses) {
        if (v.sermonCount === 0) continue;
        const verse = Q.scripturePassage(svc, { qs: base + v.verse, qe: base + v.verse, filters });
        expect(`${book.name} ${ch.chapter}:${v.verse}`, v.sermonCount, verse.total);
        expect(`${book.name} ${ch.chapter}:${v.verse} main`, v.mainCount, verse.byRole.main);
      }
    }
  }

  // Series cards vs their members; locations vs the location filter
  for (const series of Q.listSeries(svc, { filters })) {
    expect(`series ${series.name}`, series.sermonCount, listed({ seriesId: series.id }));
  }
  for (const location of Q.listLocations(svc, { filters })) {
    expect(`location ${location.name}`, location.count, listed({ location: location.name }));
  }

  // Overview (its own filter is includeArchived only)
  if (Object.keys(filters).every((k) => k === 'includeArchived')) {
    const overview = Q.overviewStats(svc, { includeArchived: filters.includeArchived });
    for (const { year, count } of overview.perYear) expect(`year ${year}`, count, listed({ year }));
    expect('undated', overview.undated, listed({ undated: true }));
    expect('total sermons', overview.totals.sermons, listed({}));
    expect('total series', overview.totals.series, Q.listSeries(svc, { filters }).length);
    expect('total locations', overview.totals.locations, Q.listLocations(svc, { filters }).length);
  }

  // Every topic chip (theme or category name) vs the topic filter
  const names = svc.db.prepare(
    'SELECT theme_name AS name FROM themes UNION SELECT category_name FROM categories'
  ).all().map((r) => r.name);
  for (const name of names) {
    const chip = Q.findEntities(svc, name, !!filters.includeArchived).topics
      .find((t) => t.name.toLowerCase() === name.toLowerCase());
    const clicked = Q.listSermons(svc, {
      filters: { includeArchived: !!filters.includeArchived, topic: name },
    }).length;
    // A topic only used by archived sermons has no chip: its click is empty too
    expect(`topic ${name}`, chip ? chip.count : 0, clicked);
  }

  // Search: facets vs adding the facet to the filters; entity chips vs the topic/series filter
  for (const q of queries) {
    const result = Q.searchUnified(svc, { q, filters, limit: 1 });
    const { facets } = result;
    if (facets) {
      const total = (extra) => {
        const again = Q.searchUnified(svc, { q, filters: { ...filters, ...extra }, limit: 1 });
        return facets.source === 'text' ? again.text.total : again.passage.total;
      };
      for (const f of facets.years) expect(`"${q}" year ${f.value}`, f.count, total({ year: f.value }));
      for (const f of facets.locations) expect(`"${q}" location ${f.value}`, f.count, total({ location: f.value }));
      for (const f of facets.series) expect(`"${q}" series ${f.name}`, f.count, total({ seriesId: f.id }));
      for (const f of facets.books) expect(`"${q}" book ${f.name}`, f.count, total({ bookId: f.id }));
    }
    const base = { includeArchived: !!filters.includeArchived };
    for (const t of result.entities.topics) {
      expect(`"${q}" topic ${t.name}`, t.count,
        Q.listSermons(svc, { filters: { ...base, topic: t.name } }).length);
    }
    for (const s of result.entities.series) {
      expect(`"${q}" series chip ${s.name}`, s.count,
        Q.listSermons(svc, { filters: { ...base, seriesId: s.id } }).length);
    }
  }
  return { checks, mismatches };
}

module.exports = { checkCountsMatchClicks };
