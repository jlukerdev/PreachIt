'use strict';

/**
 * Payload shapes of the query layer and its IPC channels: the contract the
 * Phase 2 renderer codes against. Types only; nothing is exported at runtime.
 *
 * Conventions:
 * - Every channel answers `{success: true, data}` or `{success: false, error}`
 *   (IpcResult<T> below); `data` is the return value of the query function.
 * - Field names are camelCase (the legacy `db-*` channels keep snake_case).
 * - Dates are 'YYYY-MM-DD' strings or null. A sermon with no date may still
 *   have a year (from a year folder); it
 *   counts in that year, sorts after that year's dated sermons and shows as
 *   the year. Undated means no date and no year.
 * - Archived sermons are left out everywhere unless `filters.includeArchived`
 *   is true. Every count a query returns equals the number of rows its click
 *   returns under the same filters (see each count's doc for "its click").
 * - A sermon is `planned` while its date is after today (with only a year:
 *   while the year is). It is worked out at every read, never stored. Planned
 *   sermons are in every list and count unless `filters.planned` is false,
 *   except in stats:overview, which counts preached ones.
 * - Scripture positions: `startIdx`/`endIdx` = bookId*1e6 + chapter*1e3 + verse
 *   (inclusive). Book ids are canonical 1..66 (Genesis = 1, Psalms one book).
 * - Only parsed scripture references take part in passage search and in
 *   book/chapter counts; a reference the parser could not read is kept and
 *   shown in the sermon's citations (`parsed: false`) but has no position.
 *
 * Channels (main.js) → query functions (src/main/db/queries/index.js), and
 * `window.electronAPI.v2` (preload.js):
 *
 * | channel            | v2 method          | argument                          | data              |
 * |--------------------|--------------------|-----------------------------------|-------------------|
 * | search:query       | search             | SearchParams                      | SearchResult      |
 * | scripture:passage  | scripturePassage   | PassageParams                     | PassageResult     |
 * | scripture:books    | scriptureBooks     | {filters?}                        | BookStat[]        |
 * | scripture:chapters | scriptureChapters  | bookId, {filters?}                | ChapterStats      |
 * | scripture:verses   | scriptureVerses    | bookId, chapter, {filters?}       | VerseStats        |
 * | scripture:parse    | scriptureParse     | text, {prefix?}                   | ParsedScripture   |
 * | sermons:list       | listSermons        | {filters?, sort?}                 | SermonRow[]       |
 * | sermons:detail     | sermonDetail       | sermonId                          | SermonDetail|null |
 * | series:list        | listSeries         | {filters?}                        | SeriesSummary[]   |
 * | locations:list     | listLocations      | {filters?}                        | LocationCount[]   |
 * | locations:vocabulary | locationVocabulary | -                               | LocationVocabulary |
 * | stats:overview     | overviewStats      | {today?, includeArchived?}        | OverviewStats     |
 * | topics:list        | listTopics         | {filters?}                        | TopicVocabulary   |
 * | topics:browse      | browseTopics       | TopicBrowseParams                 | TopicBrowseResult |
 * | topics:suggestions | topicSuggestions   | -                                 | {pending: TopicSuggestion[], rejected: string[]} |
 *
 * Writes (WRITE_HANDLERS; refused while the indexer runs): sermons:update,
 * sermons:revert, sermons:setArchived, sermons:setTopics(id, topicIds),
 * sermons:revertTopics(id) return the SermonDetail; sermons:delete(id) returns
 * null (the sermon leaves the library; its document stays); topics:*, groups:* and
 * suggestions:* (src/main/db/topic-writes.js) return null or {id};
 * locations:merge(names, into) (src/main/db/location-writes.js) returns
 * {into}, the location they now show under (another location when `into` is
 * its alias); locations:separate(alias) and locations:dismiss(names) return null.
 * The consolidation proposal is read by main.js (topics-proposal-get →
 * {exists, path, modifiedAt?, preview: ProposalPreview|null, error?}).
 */

/**
 * @template T
 * @typedef {{success: true, data: T} | {success: false, error: string}} IpcResult
 */

// ---------------------------------------------------------------- filters

/**
 * Filters shared by every list/search/count query. All optional; values
 * combine with AND; a list value matches any of its entries (OR), except
 * `topic`, where a sermon must have every listed topic.
 * @typedef {Object} Filters
 * @property {boolean} [includeArchived]  default false
 * @property {boolean} [planned]           true: only planned sermons; false: only preached ones (every one not planned, undated included)
 * @property {string} [today]              the date `planned` goes by, 'YYYY-MM-DD'; default the local date
 * @property {number|number[]} [year]      preached in this year (any of these years)
 * @property {boolean} [undated]           only sermons with no preached date and no year
 * @property {string} [dateFrom]           'YYYY', 'YYYY-MM' or 'YYYY-MM-DD', inclusive
 * @property {string} [dateTo]             same forms, inclusive ('2023' = to the end of 2023).
 *   A sermon with a year but no date is in a range whose years include its year
 * @property {string|string[]} [location]  exact effective location (as LocationCount.name)
 * @property {number|number[]} [seriesId]
 * @property {number|number[]} [bookId]    cites the book (any role)
 * @property {'OT'|'NT'} [testament]       cites a book of that testament
 * @property {string|string[]} [topic]     topic name (case-insensitive); all must match, or any with topicMatch 'any'
 * @property {'all'|'any'} [topicMatch]   default 'all'
 */

/** @typedef {'relevance'|'newest'|'oldest'} SearchSort */
/** @typedef {'newest'|'oldest'|'title'|'series'} ListSort  'series': series name, part, date */
/** @typedef {'main'|'reading'|'supporting'|'mention'} Role */

// ---------------------------------------------------------------- sermons

/**
 * One sermon as listed anywhere (Sermons table, search results, overview).
 * @typedef {Object} SermonRow
 * @property {number} id
 * @property {string|null} title             effective (an edit wins)
 * @property {string} filename
 * @property {string|null} preachedDate      effective
 * @property {number|null} year              the year preached: the date's, or without one the indexed year
 * @property {string|null} preachedLocation  effective, merged (Settings › Locations)
 * @property {number|null} seriesId
 * @property {string|null} seriesName
 * @property {number|null} seriesOrder       part number within the series
 * @property {boolean} archived
 * @property {boolean} planned               not preached yet: its date is after today
 * @property {boolean} edited                any field has a user edit
 * @property {string[]} editedFields         of 'title'|'summary'|'preached_date'|'preached_location'
 * @property {string[]} mainTexts            main-text citations ("Romans 8:28-30"; a list citation joined with "; ")
 * @property {string[]} topics               topic names by rank
 * @property {number[]} bookIds              books cited (any role), ascending: client-side book filtering
 */

/**
 * @typedef {Object} PassageMatch  one cited reference that overlaps the searched passage
 * @property {string} ref           display ("Romans 8:28-30")
 * @property {Role} role
 * @property {string|null} context  the sentence explaining the citation
 * @property {number} ordinal       citation order within the sermon
 * @property {number} coverage      overlap / searched verses (0..1)
 * @property {number} relevance     overlap / union of the two ranges, in verses (0..1)
 * @property {number} width         verses in the cited reference
 */

/**
 * @typedef {SermonRow & {
 *   role: Role, coverage: number, relevance: number, width: number,
 *   matches: PassageMatch[]
 * }} PassageHit  `role` etc. are the sermon's best match (matches[0])
 */

/**
 * @typedef {SermonRow & {
 *   snippet: string, matchedIn: string[], score: number
 * }} TextHit
 * snippet: HTML; all text escaped, `<mark>…</mark>` the only tags (from the
 * body when it matched, else the best-matching field). matchedIn: index
 * columns the terms were found in (title, summary, topics, scriptures,
 * application_points, series, body). score: bm25, lower is better.
 */

// ---------------------------------------------------------------- scripture

/**
 * A parsed passage (one range in one book).
 * @typedef {Object} PassageRef
 * @property {number} bookId
 * @property {string} book
 * @property {number} chapterStart
 * @property {number} verseStart
 * @property {number} chapterEnd
 * @property {number} verseEnd
 * @property {number} startIdx
 * @property {number} endIdx
 * @property {number|null} startOrd   verse number across the canon (Genesis 1:1 = 1)
 * @property {number|null} endOrd
 * @property {string} display         "Romans 8", "John 3:16-18"
 */

/**
 * @typedef {Object} ParsedScripture  scripture:parse
 * @property {PassageRef[]} refs       empty when nothing was recognised
 * @property {string|null} display     refs' displays joined with "; "
 * @property {string|null} rest        prefix mode: the text after the references
 * @property {string|null} error       why the input isn't a reference (full mode), or null
 */

/**
 * scripture:passage. Give one of: `q` (text, parsed whole: "Rom 8:28-30; 12"),
 * `refs` (from scripture:parse), `qs`+`qe` (positions, same book), or
 * `bookId` [+ `chapter`] (a whole book or chapter, as BookStat/ChapterStat
 * clicks).
 * @typedef {Object} PassageParams
 * @property {string} [q]
 * @property {Array<{startIdx: number, endIdx: number}>} [refs]
 * @property {number} [qs]
 * @property {number} [qe]
 * @property {number} [bookId]
 * @property {number} [chapter]
 * @property {Filters} [filters]
 * @property {SearchSort} [sort]   default 'relevance': role, then relevance, width, newest
 */

/**
 * @typedef {Object} PassageResult
 * @property {PassageRef[]} refs
 * @property {string|null} display
 * @property {string|null} error          input that couldn't be read as a passage
 * @property {PassageHit[]} hits           one per sermon, all of them (no paging)
 * @property {number} total                hits.length
 * @property {Record<Role, number>} byRole hits by their best role (Preached from = main + reading)
 */

/**
 * scripture:books, in canonical order (always 66 entries).
 * @typedef {Object} BookStat
 * @property {number} id
 * @property {string} name
 * @property {'OT'|'NT'} testament
 * @property {number} chapterCount
 * @property {number} sermonCount   distinct sermons citing the book; its click,
 *                                  scripturePassage({bookId}), returns this many
 * @property {number} mainCount     of those, sermons with a main text in the book
 *                                  (= that click's hits with role 'main')
 */

/**
 * @typedef {Object} ChapterStat
 * @property {number} chapter
 * @property {number} sermonCount   = scripturePassage({bookId, chapter}).total
 * @property {number} mainCount     = that click's hits with role 'main'
 */

/**
 * scripture:chapters; one entry per chapter, zeros included.
 * @typedef {{book: BookStat, chapters: ChapterStat[]}} ChapterStats
 */

/**
 * @typedef {Object} VerseStat
 * @property {number} verse
 * @property {number} sermonCount    sermons citing the verse; = scripturePassage({q: "Book c:v"}).total
 * @property {number} mainCount      of those, sermons with it in a main text (= that click's role 'main' hits)
 * @property {number} specificCount  sermons citing it in a reference narrower than the whole chapter
 */

/**
 * scripture:verses; one entry per verse of the chapter.
 * @typedef {Object} VerseStats
 * @property {{id: number, name: string}} book
 * @property {number} chapter
 * @property {number} verseCount
 * @property {number} wholeChapter   sermons citing the whole chapter (or more) in some reference
 * @property {VerseStat[]} verses
 */

// ---------------------------------------------------------------- search

/**
 * search:query
 * @typedef {Object} SearchParams
 * @property {string} q
 * @property {Filters} [filters]
 * @property {SearchSort} [sort]   default 'relevance'
 * @property {number} [limit]      text hits per page, default 50 (max 500)
 * @property {number} [offset]     default 0
 */

/**
 * The query is read as: a scripture reference at its start (→ passage), and
 * the rest as text (→ text, and it narrows the passage hits). "rom 8
 * suffering": passage Romans 8 narrowed to sermons matching "suffering"; text
 * hits for "suffering". With no reference, all of q is text.
 * @typedef {Object} SearchResult
 * @property {{q: string, passage: string|null, text: string}} query  how q was read
 * @property {(PassageResult & {passageTotal: number, textFilter: string|null})|null} passage
 *   null when q doesn't start with a reference. textFilter: the words that
 *   narrowed hits (null = none); passageTotal: hits before that narrowing.
 * @property {{hits: TextHit[], total: number, plannedCount: number, mode: 'all'|'any'|null, suggestion: string|null}} text
 *   total: all matches (hits is one page), plannedCount of them planned. mode 'all' = every word matched;
 *   'any' = nothing matched them all, so any word counts; null = no text.
 *   suggestion: when no sermon has every word (mode 'any', or nothing at
 *   all), the whole query with each word found nowhere in the library
 *   replaced by the closest word that is, if that finds sermons under the
 *   same filters ("Did you mean"); else null.
 * @property {{topics: EntityTopic[], series: EntitySeries[]}} entities
 * @property {Facets|null} facets
 */

/**
 * Topic whose name (or an alias: an old term merged into it) contains every word of the text part's search terms
 * (exclusions ignored; for a bare passage, the book names); an exact name
 * first, then most used; at most 8 topics and 5 series. count = listSermons({filters: {topic: name,
 * includeArchived}}).length: only `includeArchived` of the search's filters
 * applies, since a click opens Topics, not the filtered search.
 * @typedef {{name: string, count: number, plannedCount: number}} EntityTopic  plannedCount: those of them that are planned
 */
/** Same rule; count = listSermons({filters: {seriesId: id, includeArchived}}).length.
 * @typedef {{id: number, name: string, count: number, plannedCount: number}} EntitySeries */

/**
 * Counts over the whole result set of one section (all pages, after the
 * filters): `source` 'text' when there is text, else 'passage'. Each count is
 * what that section's total becomes when the value is added to the filters
 * (year → filters.year, location → .location, series → .seriesId, book → .bookId).
 * @typedef {Object} Facets
 * @property {'text'|'passage'|'topics'} source
 * @property {Array<{value: number, count: number}>} years            newest first
 * @property {Array<{value: string, count: number}>} locations        most used first
 * @property {Array<{id: number, name: string, count: number}>} series   most used first
 * @property {Array<{id: number, name: string, testament: 'OT'|'NT', count: number}>} books  canonical order
 */

// ---------------------------------------------------------------- detail

/**
 * @typedef {Object} Citation  one citation as the sermon gives it (a list
 *   such as "Psalm 51:2,7" is one citation of two refs)
 * @property {number} ordinal
 * @property {string} reference      displays joined with "; " (raw text when unparsed)
 * @property {string} raw            as stored by the indexer
 * @property {Role} role
 * @property {string|null} context
 * @property {boolean} parsed
 * @property {PassageRef[]} refs     empty when unparsed
 */

/**
 * @typedef {Object} SeriesSibling
 * @property {number} id
 * @property {string|null} title
 * @property {number|null} seriesOrder
 * @property {string|null} preachedDate
 * @property {number|null} year
 * @property {boolean} archived
 * @property {boolean} planned
 * @property {boolean} current       the sermon this detail is for
 */

/**
 * sermons:detail. null when there is no such sermon (archived ones load).
 * @typedef {Object} SermonDetail
 * @property {number} id
 * @property {string} filename
 * @property {string} filepath        as stored (relative to the sermon folder)
 * @property {string|null} absolutePath
 * @property {boolean} documentExists  whether the document is at absolutePath (false: moved, renamed or deleted)
 * @property {string|null} title             effective values (an edit wins) ...
 * @property {string|null} summary
 * @property {string|null} preachedDate
 * @property {number|null} year      the date's year, or without a date the indexed year
 * @property {string|null} preachedLocation
 * @property {string|null} preachedLocationWritten  as the edit or the document writes it, before merging
 * @property {{title: string|null, summary: string|null, preachedDate: string|null, preachedYear: number|null, preachedLocation: string|null}} indexed
 * @property {{date: PreachedSourceKind, location: PreachedSourceKind, year: PreachedSourceKind, title: PreachedSourceKind}|null} preachedSource
 *   where the indexed values came from (null: indexed before folder layouts)
 *   ... and what the indexer found, for "Edited" / revert
 * @property {boolean} edited
 * @property {string[]} editedFields  'title'|'summary'|'preached_date'|'preached_location'
 * @property {boolean} archived
 * @property {boolean} planned        not preached yet: its date is after today
 * @property {boolean} analyzed       Claude has read this sermon's document (perhaps before it last changed)
 * @property {string|null} indexedAt
 * @property {string|null} lastModified
 * @property {Citation[]} mainTexts   main-role citations (also in `citations`)
 * @property {Citation[]} citations   all, main → reading → supporting → mention, then citation order
 * @property {string[]} topics        topic names by rank (as topicTags)
 * @property {TopicTag[]} topicTags
 * @property {boolean} topicsEdited    the user chose these topics (re-indexing keeps them; revert re-derives)
 * @property {string[]} rawTopics      what Claude returned when indexing (themes, category or topics), as written
 * @property {Array<{point: string, description: string|null}>} applicationPoints  sermon points
 * @property {string[]} tone
 * @property {{id: number, name: string, folderPath: string, absolutePath: string|null,
 *   position: number, count: number, prev: SeriesSibling|null, next: SeriesSibling|null,
 *   sermons: SeriesSibling[]}|null} series
 *   sermons: non-archived members plus this one, in series order (part, then
 *   date); position is this sermon's 1-based place in it; prev/next neighbours.
 */

/**
 * @typedef {Object} TopicTag
 * @property {number} id
 * @property {string} name
 * @property {number|null} groupId
 * @property {string|null} groupName
 */

// ---------------------------------------------------------------- topics

/**
 * @typedef {Object} TopicSummary
 * @property {number} id
 * @property {string} name
 * @property {string} slug
 * @property {string|null} description
 * @property {number|null} groupId
 * @property {string|null} groupName
 * @property {number} count       sermons with the topic under the filters
 *                                (= listSermons({filters: {...filters, topic: name}}).length)
 * @property {string[]} aliases   other names that map to it (old terms, former names)
 */

/**
 * @typedef {Object} TopicGroupSummary
 * @property {number} id
 * @property {string} name
 * @property {string} slug
 * @property {string|null} description
 * @property {number} count       distinct sermons with any of its topics
 * @property {TopicSummary[]} topics   by name
 */

/**
 * topics:list. `curated`: a consolidated vocabulary has been applied
 * (before that, topics are the raw themes and categories, ungrouped).
 * @typedef {Object} TopicVocabulary
 * @property {boolean} curated
 * @property {string|null} appliedAt
 * @property {number} topicCount
 * @property {TopicGroupSummary[]} groups   in their order
 * @property {TopicSummary[]} ungrouped
 * @property {number} pendingSuggestions    distinct names waiting for review
 */

/**
 * topics:browse
 * @typedef {Object} TopicBrowseParams
 * @property {string[]} [topics]       selected topic names (case-insensitive)
 * @property {'all'|'any'} [match]     default 'all'
 * @property {string} [q]              optional text, searched as on the Search page
 * @property {Filters} [filters]       any topic filters in here are ignored
 * @property {'relevance'|'newest'|'oldest'|'title'} [sort]  default relevance with text, else newest
 * @property {number} [limit]          default and max 500
 */

/**
 * @typedef {Object} TopicBrowseResult
 * @property {TopicTag[]} selected     the selection as resolved
 * @property {string[]} missing        selected names that aren't topics (renamed or deleted)
 * @property {'all'|'any'} match
 * @property {string} q
 * @property {number} total            sermons in the result
 * @property {Array<SermonRow|TextHit>} hits   SermonRow without text, TextHit with it
 * @property {'all'|'any'|null} textMode
 * @property {Record<number, number>} counts   topic id → the total once it is chosen too
 *   (what clicking it gives). Nothing chosen: sermons with it under the filters and text.
 *   'all': sermons in the result that have it. 'any': the result plus its sermons outside
 *   it (so a count equal to `total` means choosing it adds nothing). A chosen topic: its
 *   own sermons under the filters and text.
 * @property {Record<number, number>} groupCounts  group id → distinct sermons with any of its
 *   topics, in the result with 'all', else under the filters and text
 * @property {Array<{id: number, name: string, count: number}>} related  'all' only: topics
 *   most often found with the selection in the result (count = sermons in the result having
 *   it, the total once it is added), at most 8
 * @property {Facets} facets           over the result
 */

/**
 * A name waiting for review: the indexer met it and no topic or alias covers it.
 * origins: 'unknown' (Claude used a name outside the vocabulary) and/or 'suggested'
 * (Claude proposed it as a new topic).
 * @typedef {Object} TopicSuggestion
 * @property {string} name
 * @property {Array<'unknown'|'suggested'>} origins
 * @property {string} firstSeen
 * @property {Array<{id: number, title: string}>} sermons
 */

/**
 * What applying a consolidation proposal would give (see proposalPreview).
 * Counts are non-archived sermons.
 * @typedef {{name: string, description: string|null, count: number,
 *   terms: Array<{term: string, sermons: number}>}} ProposalTopic
 * @typedef {Object} ProposalPreview
 * @property {string|null} createdAt
 * @property {string|null} model
 * @property {Array<{name: string, description: string|null, topics: ProposalTopic[]}>} groups
 * @property {ProposalTopic[]} ungrouped
 * @property {{groups: number, topics: number, terms: number, termsMapped: number,
 *   sermonsTagged: number, sermonsUntagged: number, singleUse: string[], unused: string[]}} stats
 * @property {Array<{term: string, sermons: number}>} unmapped
 * @property {string[]} warnings
 */

// ---------------------------------------------------------------- series, locations, overview

/**
 * series:list, by name. Only series with at least one sermon under the filters.
 * @typedef {Object} SeriesSummary
 * @property {number} id
 * @property {string} name
 *   with its year when, in a managed library, another series has the same name ("Easter (2025)")
 * @property {number|null} year      its year folder in a managed library, else null
 * @property {string} group          first folder of its path ("Holidays")
 * @property {string} folderPath
 * @property {string|null} absolutePath
 * @property {string|null} description
 * @property {number} sermonCount    = listSermons({filters: {...filters, seriesId: id}}).length
 * @property {number} plannedCount   those of them that are planned
 * @property {string|null} firstDate
 * @property {string|null} lastDate
 * @property {number|null} firstYear  the years its sermons were preached in, year-only sermons included
 * @property {number|null} lastYear
 * @property {Array<{id: number, name: string, sermonCount: number}>} books
 *   books its sermons take a main text from, canonical order
 */

/**
 * locations:list, most used first. Sermons with no location (NULL or '') have no entry.
 * @typedef {Object} LocationCount
 * @property {string} name
 * @property {number} count          = listSermons({filters: {...filters, location: name}}).length
 * @property {number} plannedCount   those of them that are planned
 * @property {string|null} lastPreached   planned sermons left out
 */

/**
 * Settings › Locations (locations:vocabulary): every location in use,
 * archived sermons included, most used first.
 * @typedef {Object} LocationEntry
 * @property {number|null} id          its locations row (null: not merged with anything)
 * @property {string} name
 * @property {number} count             sermons, archived left out (= the Sermons list filtered by it)
 * @property {number} archivedCount
 * @property {Array<{name: string, count: number}>} variants  other ways sermons write it (archived included)
 * @property {string[]} aliases          every name merged into it, used or not
 */

/**
 * @typedef {Object} LocationMergeSuggestion  names that look like one place
 * @property {string} into      the most used of them
 * @property {string[]} names   the others
 * @property {string} key       signature (dismissing it hides this set)
 */

/**
 * @typedef {Object} LocationVocabulary
 * @property {LocationEntry[]} locations
 * @property {LocationMergeSuggestion[]} suggestions
 */

/**
 * stats:overview. `today` ('YYYY-MM-DD', default the local date) anchors
 * "this week in past years" and what is planned. Its counts are of preached
 * sermons, so their clicks filter by `planned: false`.
 * @typedef {Object} OverviewStats
 * @property {SermonRow[]} recent        last 8 preached (dated), newest first
 * @property {SermonRow[]} upcoming      next 8 planned, soonest first
 * @property {{sermons: number, series: number, locations: number}} planned
 *   sermons = listSermons({filters: {planned: true}}).length; series and
 *   locations: those with only planned sermons, which `totals` leaves out
 * @property {Array<SermonRow & {yearsAgo: number}>} thisWeek
 *   preached in an earlier year within 3 days of today's month/day, newest first
 * @property {Array<{year: number, count: number}>} perYear   ascending; count = listSermons({filters: {year, planned: false}}).length
 * @property {number} undated             = listSermons({filters: {undated: true}}).length
 * @property {BookStat[]} bookCoverage    scripture:books, preached sermons
 * @property {{sermons: number, archived: number, series: number, locations: number,
 *   booksPreached: number, booksWithMainText: number}} totals
 *   with {planned: false}: sermons = listSermons().length; series = series:list
 *   length; locations = locations:list length; archived = sermons hidden by the archive filter
 * @property {string|null} lastIndexed    ISO timestamp of the last indexer run
 */

/**
 * The library's layout (src/main/library-layout.js)
 * @typedef {'location'|'year'|'series'|'group'} LayoutRole
 * @typedef {'YMD'|'MDY'|'DMY'|'MD'|'DM'} LayoutDateOrder
 * @typedef {'folder'|'folderWithYear'|'folderWithLocation'} LayoutSeriesName
 * @typedef {Object} LibraryLayout
 * @property {1} version
 * @property {'markers'|'levels'|'managed'} mode  markers: series are folders holding a .library file;
 *   levels: each folder level has a role; managed: the app's own structure
 * @property {LayoutRole[]} levels
 * @property {string[]} notSeries        series-level folders (relative, "/") that aren't series
 * @property {LayoutSeriesName} seriesName
 * @property {{date: LayoutDateOrder|null, title: boolean}} filename
 */

/**
 * layout:get. layout is null (and error says why) when the stored one can't be used.
 * @typedef {Object} LayoutInfo
 * @property {LibraryLayout|null} layout  the default (markers) when none is saved
 * @property {boolean} saved
 * @property {string|null} error
 */

/**
 * layout:suggest
 * @typedef {Object} LayoutSuggestion
 * @property {LibraryLayout} layout
 * @property {{levels: Array<'high'|'low'>, date: 'high'|'low'|null}} confidence
 * @property {LayoutDateOrder|null} dateOrder
 * @property {LayoutDateOrder[]|null} dateAmbiguous  orders that read the names equally well (ask the user)
 * @property {{name: string} & Partial<Record<LayoutDateOrder, {month: number, day: number, year: number|null}>>|null} dateExample
 *   when ambiguous: a file name (no .docx) the two orders read differently, and each reading
 * @property {number} dateMatched     names with a date in the suggested order
 * @property {number} documents
 * @property {string[]} examples       document paths to show as examples (most common depth first)
 */

/**
 * One document as a layout reads it (layout:preview)
 * @typedef {Object} LayoutPreviewRow
 * @property {string} relative
 * @property {string|null} series
 * @property {string|null} seriesFolder
 * @property {string|null} location
 * @property {number|null} year
 * @property {string|null} date
 * @property {string|null} title
 * @property {number|null} order
 * @property {string[]} warnings  'yearMismatch' | 'yearFolderUnmatched'
 */

/**
 * @typedef {Object} LayoutFieldCount
 * @property {boolean} asked       the layout looks for it
 * @property {number} matched
 * @property {number} unmatched    (order: of a series' documents)
 * @property {string[]} unmatchedFiles  first 50, only for asked fields
 */

/**
 * layout:preview(folder, layout, {sample}): what a layout makes of a folder, no database needed
 * @typedef {Object} LayoutPreview
 * @property {LibraryLayout} layout   validated
 * @property {number} documents       every Word document in the folder
 * @property {number} indexed         those the layout reads
 * @property {number} notIndexed
 * @property {string[]} notIndexedFiles
 * @property {LayoutPreviewRow[]} rows   a spread sample
 * @property {Record<'series'|'location'|'year'|'date'|'title'|'order', LayoutFieldCount>} fields
 * @property {Record<string, {count: number, files: string[]}>} warnings
 * @property {Array<{folder: string, name: string, documents: number, excluded: boolean}>} series
 *   series-level folders; excluded: left out by notSeries
 * @property {number} seriesCount     series a run makes
 */

/**
 * @typedef {'series'|'order'|'date'|'location'|'year'|'title'} LayoutField
 * @typedef {Object} LayoutChange
 * @property {number} id
 * @property {string} filepath
 * @property {Partial<Record<LayoutField, {from: string|number|null, to: string|number|null, edited: boolean}>>} fields
 *   edited: the user's edit still shows instead
 */

/**
 * layout:diff(layout?): what --reapply-layout would change (default: the stored layout)
 * @typedef {Object} LayoutDiff
 * @property {LibraryLayout} layout
 * @property {number} sermons
 * @property {number} changed
 * @property {Record<LayoutField, number>} fields
 * @property {number} seriesCreated
 * @property {number} seriesRenamed
 * @property {number} seriesRemoved
 * @property {number} notInLayout
 * @property {LayoutChange[]} changes   first 500
 * @property {{created: Array<{folder: string, name: string}>, renamed: Array<{folder: string, from: string, to: string}>,
 *   removed: Array<{folder: string, name: string}>}} series
 * @property {string[]} notInLayoutFiles
 */

/**
 * @typedef {'filename'|'folder'|'document'|null} PreachedSourceKind
 */

// ---------------------------------------------------------------- sermon text (the chat's tools)

/**
 * sermonText(svc, id, {offset?, maxChars?}): a page of a sermon's body text.
 * Offsets count UTF-16 code units of sermon_text.body.
 * @typedef {Object} SermonTextPage
 * @property {number} id
 * @property {string|null} title
 * @property {string|null} date
 * @property {number|null} year
 * @property {boolean} archived     readable by id, but flagged
 * @property {boolean} planned
 * @property {boolean} hasText      false: no text was extracted for it
 * @property {string} text          this page, ending at a paragraph break near maxChars when it can
 * @property {number} offset
 * @property {number|null} nextOffset  where the next page starts; null at the end
 * @property {number} totalChars
 */

/**
 * searchSnippets(svc, params): full-text matches with the words around them
 * @typedef {Object} SnippetParams
 * @property {string} q
 * @property {number[]} [sermonIds]  only these sermons (at most 500; archived ones included)
 * @property {number} [limit]        1–50, default 10
 * @property {Filters} [filters]     archived sermons are left out unless includeArchived
 */

/**
 * @typedef {Object} SnippetHit
 * @property {number} id
 * @property {string|null} title
 * @property {string|null} date
 * @property {number|null} year
 * @property {boolean} archived
 * @property {boolean} planned
 * @property {boolean} inBody   the snippet is from the body (else from the title, summary, topics…)
 * @property {string} snippet   plain text; matches between « and »
 */

/**
 * @typedef {Object} SnippetResult
 * @property {string} query
 * @property {'all'|'any'|null} mode   any: nothing had every word, so any word; null: no match
 * @property {number} total
 * @property {number} plannedCount     those of them that are planned
 * @property {boolean} truncated       more matched than are listed
 * @property {SnippetHit[]} hits
 */

module.exports = {};
