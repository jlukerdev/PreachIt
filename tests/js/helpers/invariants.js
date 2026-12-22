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

  if (filters.planned === undefined) expect('preached and planned', listed({}), listed({ planned: false }) + listed({ planned: true }));

  // Series cards vs their members; locations vs the location filter
  for (const series of Q.listSeries(svc, { filters })) {
    expect(`series ${series.name}`, series.sermonCount, listed({ seriesId: series.id }));
    expect(`series ${series.name} planned`, series.plannedCount, filters.planned === false ? 0 : listed({ seriesId: series.id, planned: true }));
  }
  for (const location of Q.listLocations(svc, { filters })) {
    expect(`location ${location.name}`, location.count, listed({ location: location.name }));
    expect(`location ${location.name} planned`, location.plannedCount, filters.planned === false ? 0 : listed({ location: location.name, planned: true }));
  }

  // Overview (its own filter is includeArchived only; it counts preached sermons)
  if (Object.keys(filters).every((k) => k === 'includeArchived')) {
    const overview = Q.overviewStats(svc, { includeArchived: filters.includeArchived });
    for (const { year, count } of overview.perYear) expect(`year ${year}`, count, listed({ year, planned: false }));
    expect('undated', overview.undated, listed({ undated: true }));
    expect('total sermons', overview.totals.sermons, listed({ planned: false }));
    expect('planned sermons', overview.planned.sermons, listed({ planned: true }));
    // Those with only planned sermons are told apart, so the two make the whole list
    expect('total series', overview.totals.series + overview.planned.series, Q.listSeries(svc, { filters }).length);
    expect('total locations', overview.totals.locations + overview.planned.locations, Q.listLocations(svc, { filters }).length);
    for (const b of overview.bookCoverage) expect(`coverage ${b.name}`, b.sermonCount, listed({ bookId: b.id, planned: false }));
  }

  // Topics page: every topic and group count vs the topic filter
  const vocabulary = Q.listTopics(svc, { filters });
  for (const group of vocabulary.groups) {
    const groupTopics = group.topics.map((t) => t.name);
    expect(`group ${group.name}`, group.count,
      groupTopics.length ? listed({ topic: groupTopics, topicMatch: 'any' }) : 0);
    for (const t of group.topics) expect(`topic list ${t.name}`, t.count, listed({ topic: t.name }));
  }
  for (const t of vocabulary.ungrouped) expect(`topic list ${t.name}`, t.count, listed({ topic: t.name }));

  // Topic browser: with one topic chosen (matching all), each count is the
  // total once that topic is added; with nothing chosen, the total alone
  const used = [...vocabulary.groups.flatMap((g) => g.topics), ...vocabulary.ungrouped]
    .filter((t) => t.count > 0).sort((a, b) => b.count - a.count).slice(0, 4);
  const browse = (topics, match = 'all') => Q.browseTopics(svc, { topics, match, filters, limit: 1 });
  const none = browse([]);
  for (const t of used) {
    expect(`browse ${t.name} alone`, none.counts[t.id] ?? 0, browse([t.name]).total);
    const withIt = browse([t.name]);
    for (const other of used) {
      if (other.id === t.id) continue;
      expect(`browse ${t.name} + ${other.name}`, withIt.counts[other.id] ?? 0, browse([t.name, other.name]).total);
    }
    for (const r of withIt.related) expect(`related ${t.name} → ${r.name}`, r.count, browse([t.name, r.name]).total);
    for (const f of withIt.facets.years) {
      expect(`browse ${t.name} year ${f.value}`, f.count,
        Q.browseTopics(svc, { topics: [t.name], filters: { ...filters, year: f.value }, limit: 1 }).total);
    }
  }
  // Matching any: each count is the union once that topic is added; with
  // words too, every count is what the click gives under the same words
  const everyTopic = [...vocabulary.groups.flatMap((g) => g.topics), ...vocabulary.ungrouped].slice(0, 30);
  if (used.length >= 2) {
    const pair = [used[0].name, used[1].name];
    const anyOf = browse(pair, 'any');
    for (const t of everyTopic) {
      if (pair.includes(t.name)) continue;
      expect(`browse any ${pair.join(' | ')} + ${t.name}`, anyOf.counts[t.id] ?? 0, browse([...pair, t.name], 'any').total);
    }
    for (const q of queries.slice(0, 2)) {
      const withText = (topics, match = 'all') => Q.browseTopics(svc, { topics, match, q, filters, limit: 1 });
      for (const [chosen, match] of [[[], 'all'], [[pair[0]], 'all'], [pair, 'any']]) {
        const result = withText(chosen, match);
        for (const t of used) {
          if (chosen.includes(t.name)) continue;
          expect(`browse "${q}" ${match} ${chosen.join(' | ') || '(none)'} + ${t.name}`, result.counts[t.id] ?? 0,
            withText([...chosen, t.name], match).total);
        }
      }
    }
  }

  // Every topic chip vs the topic filter
  const names = svc.db.prepare('SELECT name FROM topics').all().map((r) => r.name);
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
