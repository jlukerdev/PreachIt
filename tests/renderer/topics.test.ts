// Phase 4 against a fake main process: the Topics view (choose and combine
// topics, All/Any, related topics, counts that follow the result; 2.5.1:
// collapsible groups), the
// Settings › Topics page (vocabulary edits, the review queue, the
// consolidation proposal and Apply through the indexer), and the helpers.
import { ipcLike } from './helpers';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/svelte';
import Topics from '../../src/Application/App/electron/src/renderer/views/Topics.svelte';
import TopicSettings from '../../src/Application/App/electron/src/renderer/views/TopicSettings.svelte';
import ConfirmHost from '../../src/Application/App/electron/src/renderer/lib/components/ConfirmHost.svelte';
import { app, invalidate } from '../../src/Application/App/electron/src/renderer/lib/stores/app.svelte';
import { indexer } from '../../src/Application/App/electron/src/renderer/lib/stores/indexer.svelte';
import { navigate, route, startRouter } from '../../src/Application/App/electron/src/renderer/lib/router.svelte';
import { parseTopicParam, topicsHref } from '../../src/Application/App/electron/src/renderer/lib/topic-links';
import { parseLine } from '../../src/Application/App/electron/src/renderer/lib/indexer-output';
import type {
  ProposalFile,
  SermonRow,
  TopicBrowseParams,
  TopicBrowseResult,
  TopicSummary,
  TopicVocabulary,
} from '../../src/Application/App/electron/src/renderer/lib/types';

const tick = () => new Promise((r) => setTimeout(r, 0));

function topic(id: number, name: string, groupId: number | null, count: number, aliases: string[] = []): TopicSummary {
  return { id, name, slug: name.toLowerCase(), description: null, groupId, groupName: groupId ? 'Christian Life' : null, count, aliases };
}

function vocabulary(curated = true): TopicVocabulary {
  return {
    curated,
    appliedAt: curated ? '2026-12-01T10:00:00Z' : null,
    topicCount: 4,
    pendingSuggestions: 1,
    groups: curated
      ? [
          { id: 10, name: 'Christian Life', slug: 'christian-life', description: null, count: 6, topics: [topic(1, 'Hope', 10, 4, ['Christian Hope']), topic(2, 'Suffering', 10, 3), topic(3, 'Prayer', 10, 2)] },
          { id: 11, name: 'Church', slug: 'church', description: null, count: 1, topics: [topic(4, 'Missions', 11, 1)] },
        ]
      : [],
    ungrouped: curated ? [] : [topic(1, 'Hope', null, 4), topic(2, 'Suffering', null, 3), topic(3, 'Prayer', null, 2), topic(4, 'Missions', null, 1)],
  };
}

function row(id: number, topics: string[]): SermonRow {
  return {
    id, title: `Sermon ${id}`, filename: `s${id}.docx`, preachedDate: '2024-01-07', year: 2024, preachedLocation: 'OGBC',
    seriesId: null, seriesName: null, seriesOrder: null, archived: false, edited: false, editedFields: [],
    mainTexts: ['Romans 8:28'], topics, bookIds: [45],
  };
}

// Sermons 1-2 have Hope and Suffering, 3 Hope alone, 4 Suffering alone
const TAGS: Record<number, string[]> = { 1: ['Hope', 'Suffering'], 2: ['Hope', 'Suffering', 'Prayer'], 3: ['Hope'], 4: ['Suffering'] };
const IDS: Record<string, number> = { Hope: 1, Suffering: 2, Prayer: 3, Missions: 4 };

function browse(params: TopicBrowseParams): TopicBrowseResult {
  const chosen = params.topics ?? [];
  const match = params.match ?? 'all';
  const sermons = Object.keys(TAGS).map(Number).filter((id) =>
    !chosen.length || (match === 'all' ? chosen.every((t) => TAGS[id].includes(t)) : chosen.some((t) => TAGS[id].includes(t))));
  // As browseTopics: each count is the total once that topic is chosen too
  const counts: Record<number, number> = {};
  const all = Object.keys(TAGS).map(Number);
  for (const [name, id] of Object.entries(IDS)) {
    const has = (s: number) => TAGS[s].includes(name);
    if (!chosen.length || chosen.includes(name)) counts[id] = all.filter(has).length;
    else if (match === 'all') counts[id] = sermons.filter(has).length;
    else counts[id] = sermons.length + all.filter((s) => has(s) && !sermons.includes(s)).length;
  }
  const related = chosen.length && match === 'all'
    ? Object.entries(IDS).filter(([name]) => !chosen.includes(name)).map(([name, id]) => ({ id, name, count: sermons.filter((s) => TAGS[s].includes(name)).length })).filter((r) => r.count)
    : [];
  return {
    selected: chosen.map((name) => ({ id: IDS[name], name, groupId: 10, groupName: 'Christian Life' })),
    missing: [], match, q: params.q ?? '', total: sermons.length,
    hits: sermons.map((id) => row(id, TAGS[id])), textMode: null, counts, groupCounts: { 10: sermons.length }, related,
    facets: { source: 'topics', years: [{ value: 2024, count: sermons.length }], locations: [], series: [], books: [] },
  };
}

const PROPOSAL: ProposalFile = {
  exists: true,
  path: '/lib/sermon_index.topic_proposal.json',
  modifiedAt: '2026-12-04T09:00:00Z',
  error: null,
  preview: {
    createdAt: '2026-12-04T09:00:00Z',
    model: 'claude-opus-5-5',
    groups: [{ name: 'Christian Life', description: null, topics: [{ name: 'Hope', description: null, count: 3, terms: [{ term: 'Christian Hope', sermons: 2 }] }, { name: 'Grief', description: null, count: 1, terms: [] }] }],
    ungrouped: [],
    stats: { groups: 1, topics: 2, terms: 5, termsMapped: 4, sermonsTagged: 4, sermonsUntagged: 0, singleUse: ['Grief'], unused: [] },
    unmapped: [{ term: 'Family Structure', sermons: 1 }],
    warnings: ['A warning about the proposal'],
  },
};

// A sermon for the detail pane (Hope, id 1)
const SERMON = {
  id: 1, filename: 's1.docx', filepath: 'R/s1.docx', absolutePath: '/lib/R/s1.docx', title: 'Sermon 1', summary: '',
  preachedDate: null, year: null, preachedLocation: null, indexed: {}, edited: false, editedFields: [], archived: false,
  indexedAt: null, lastModified: null, mainTexts: [], citations: [], topics: ['Hope'],
  topicTags: [{ id: 1, name: 'Hope', groupId: 10, groupName: 'Christian Life' }, { id: 2, name: 'Suffering', groupId: 10, groupName: 'Christian Life' }],
  topicsEdited: false, rawTopics: [], applicationPoints: [], tone: [], series: null,
};

let curated = true;
const api = {
  v2: {
    listTopics: vi.fn(async () => ({ success: true, data: vocabulary(curated) })),
    browseTopics: vi.fn(async (params: TopicBrowseParams) => ({ success: true, data: browse(params) })),
    topicSuggestions: vi.fn(async () => ({
      success: true,
      data: { pending: [{ name: 'Lament', origins: ['suggested'], firstSeen: '2026-12-02T00:00:00Z', sermons: [{ id: 7, title: 'How Long?' }] }], rejected: ['Stuff'] },
    })),
    updateTopic: vi.fn(async () => ({ success: true, data: null })),
    rejectSuggestion: vi.fn(async () => ({ success: true, data: null })),
    unrejectSuggestion: vi.fn(async () => ({ success: true, data: null })),
    mapSuggestion: vi.fn(async () => ({ success: true, data: null })),
    sermonDetail: vi.fn(async () => ({ success: true, data: null })),
    listLocations: vi.fn(async () => ({ success: true, data: [] })),
  },
  topicsProposal: {
    get: vi.fn(async () => ({ success: true, data: PROPOSAL })),
    reveal: vi.fn(async () => ({ success: true })),
    discard: vi.fn(async () => ({ success: true })),
  },
  startIndexer: vi.fn(async () => ({ success: true })),
  openDocument: vi.fn(async () => ({ success: true })),
};

async function goTo(hash: string) {
  startRouter('/overview');
  history.replaceState(null, '', hash);
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await tick();
}

beforeEach(() => {
  cleanup();
  curated = true;
  indexer.running = false;
  indexer.topicStep = null;
  (window as unknown as { electronAPI: unknown }).electronAPI = ipcLike(api);
  Object.assign(app, {
    ready: true,
    connected: true,
    schema: { version: 6, required: 6, needsUpgrade: false, newerThanApp: false },
    info: { platform: 'darwin' },
    config: { sermonFolder: '/lib', databaseLocation: '/lib/sermon_index.db', hasApiKey: true, apiKeyHint: 'kkkk', enableClaudeIntegration: true },
  });
  vi.clearAllMocks();
});

describe('helpers', () => {
  it('topic links carry the selection in t, joined with |', () => {
    expect(topicsHref(['Hope', 'Grief'])).toBe('#/topics?t=Hope%7CGrief');
    expect(topicsHref(['Hope'], { sermon: 3 })).toBe('#/topics?t=Hope&sermon=3');
    expect(parseTopicParam(' Hope |grief||HOPE')).toEqual(['Hope', 'grief']);
    expect(parseTopicParam(undefined)).toEqual([]);
  });

  it('parses the indexer’s topic step events', () => {
    const line = JSON.stringify({ type: 'topics-apply', level: 'info', payload: 'Applied', data: { topics: 118 } });
    expect(parseLine(line)).toEqual({ kind: 'topics', step: 'apply', level: 'info', text: 'Applied', data: { topics: 118 } });
    const proposal = JSON.stringify({ type: 'topics-proposal', level: 'warning', payload: 'Wrote it', data: { groups: 15 } });
    expect(parseLine(proposal)).toMatchObject({ kind: 'topics', step: 'propose', level: 'warning' });
  });
});

describe('Topics view', () => {
  it('lists the vocabulary by group; choosing a topic shows its sermons', async () => {
    await goTo('#/topics');
    render(Topics, { active: true });
    const list = await screen.findByRole('complementary', { name: 'Topic list' });
    expect(await within(list).findByRole('region', { name: 'Christian Life' })).toBeTruthy();
    // No sermon has Missions under these (fake) counts: hidden until chosen
    await waitFor(() => expect(within(list).queryByRole('button', { name: /Missions/ })).toBeNull());
    expect(screen.getByText('Browse by topic')).toBeTruthy();

    await fireEvent.click(within(list).getByRole('button', { name: /Hope/ }));
    await waitFor(() => expect(route.query.t).toBe('Hope'));
    await waitFor(() => expect(api.v2.browseTopics).toHaveBeenLastCalledWith(expect.objectContaining({ topics: ['Hope'], match: 'all' })));
    expect(await screen.findByRole('button', { name: /Sermon 3/ })).toBeTruthy();
    expect(within(list).getByRole('button', { name: /Hope/ }).getAttribute('aria-pressed')).toBe('true');
  });

  it('combines topics: All by default, Any on request; related topics add to the selection', async () => {
    await goTo('#/topics?t=Hope|Suffering');
    render(Topics, { active: true });
    expect(await screen.findByRole('button', { name: /Sermon 1/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /Sermon 2/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Sermon 3/ })).toBeNull();
    // Left-hand counts are within the result when matching all: Prayer would leave 1
    const list = screen.getByRole('complementary', { name: 'Topic list' });
    expect(within(list).getByRole('button', { name: /Prayer/ }).textContent).toContain('1');

    await fireEvent.click(screen.getByRole('button', { name: /\+ Prayer/ }));
    await waitFor(() => expect(route.query.t).toBe('Hope|Suffering|Prayer'));
    await fireEvent.click(screen.getByRole('button', { name: 'Remove Prayer' }));
    await waitFor(() => expect(route.query.t).toBe('Hope|Suffering'));

    await fireEvent.click(screen.getByRole('radio', { name: 'Any of these' }));
    await waitFor(() => expect(route.query.match).toBe('any'));
    expect(await screen.findByRole('button', { name: /Sermon 4/ })).toBeTruthy();
    // Any: Prayer's sermons are all in the result already, so choosing it would add nothing
    await waitFor(() => expect(within(list).queryByRole('button', { name: /Prayer/ })).toBeNull());
    expect(screen.queryByRole('region', { name: 'Topics often found with these' })).toBeNull();

    await fireEvent.click(screen.getByRole('button', { name: 'Remove Hope' }));
    await waitFor(() => expect(route.query.t).toBe('Suffering'));
  });

  it('an unsaved edit in its pane only holds navigation within Topics', async () => {
    api.v2.sermonDetail.mockResolvedValue({ success: true, data: SERMON });
    await goTo('#/topics?t=Hope&sermon=1');
    render(Topics, { active: true });
    render(ConfirmHost);
    await fireEvent.click(await screen.findByRole('button', { name: 'Edit topics' }));
    await fireEvent.click(await screen.findByRole('button', { name: 'Remove Suffering' }));
    // Another view: no question (the pane keeps the draft while Topics is hidden)
    expect(await navigate('/search')).toBe(true);
    expect(await navigate('/sermons', { query: { id: '5' } })).toBe(true);
    expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
    // Another sermon within Topics: asked
    const leaving = navigate('/topics', { query: { t: 'Hope', sermon: '3' } });
    await fireEvent.click(await screen.findByRole('button', { name: 'Keep editing' }));
    expect(await leaving).toBe(false);
    api.v2.sermonDetail.mockReset();
  });

  it('before consolidation, points to Settings › Topics', async () => {
    curated = false;
    await goTo('#/topics');
    render(Topics, { active: true });
    const link = await screen.findByRole('link', { name: /Consolidate them in Settings/ });
    expect(link.getAttribute('href')).toBe('#/settings/topics');
  });
});

describe('Topics view: collapsible groups', () => {
  const KEY = 'preachit.topicGroupsCollapsed';
  const list = () => screen.getByRole('complementary', { name: 'Topic list' });
  const header = (name: string) => within(list()).getByRole('button', { name: new RegExp(`^${name}`) });

  beforeEach(() => {
    localStorage.removeItem(KEY);
    // A sermon with Missions, so both groups show
    TAGS[5] = ['Missions'];
  });
  afterEach(() => {
    delete TAGS[5];
    localStorage.removeItem(KEY);
  });

  it('a group heading collapses and expands its topics, remembered on this computer', async () => {
    await goTo('#/topics');
    const view = render(Topics, { active: true });
    await within(await screen.findByRole('complementary', { name: 'Topic list' })).findByRole('button', { name: /Missions/ });
    expect(header('Christian Life').getAttribute('aria-expanded')).toBe('true');
    await fireEvent.click(header('Christian Life'));
    expect(header('Christian Life').getAttribute('aria-expanded')).toBe('false');
    expect(within(list()).queryByRole('button', { name: /Hope/ })).toBeNull();
    expect(within(list()).getByRole('button', { name: /Missions/ })).toBeTruthy();
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual(['Christian Life']);

    view.unmount();
    render(Topics, { active: true });
    await within(await screen.findByRole('complementary', { name: 'Topic list' })).findByRole('button', { name: /Missions/ });
    expect(header('Christian Life').getAttribute('aria-expanded')).toBe('false');
    await fireEvent.click(header('Christian Life'));
    expect(within(list()).getByRole('button', { name: /Hope/ })).toBeTruthy();
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('Collapse all and Expand all', async () => {
    await goTo('#/topics');
    render(Topics, { active: true });
    await within(await screen.findByRole('complementary', { name: 'Topic list' })).findByRole('button', { name: /Missions/ });
    const expand = screen.getByRole('button', { name: 'Expand all' }) as HTMLButtonElement;
    const collapse = screen.getByRole('button', { name: 'Collapse all' }) as HTMLButtonElement;
    expect(expand.disabled).toBe(true);
    await fireEvent.click(collapse);
    expect(header('Christian Life').getAttribute('aria-expanded')).toBe('false');
    expect(header('Church').getAttribute('aria-expanded')).toBe('false');
    expect(collapse.disabled).toBe(true);
    await fireEvent.click(expand);
    expect(header('Christian Life').getAttribute('aria-expanded')).toBe('true');
    expect(header('Church').getAttribute('aria-expanded')).toBe('true');
    // Only shown when the list is arranged by group
    await fireEvent.click(screen.getByRole('radio', { name: 'A–Z' }));
    expect(screen.queryByRole('button', { name: 'Expand all' })).toBeNull();
  });

  it('a collapsed group says how many of its topics are chosen', async () => {
    localStorage.setItem(KEY, JSON.stringify(['Christian Life']));
    await goTo('#/topics?t=Hope|Suffering');
    render(Topics, { active: true });
    await screen.findByRole('button', { name: /Sermon 1/ });
    expect(header('Christian Life').textContent).toContain('2 chosen');
  });

  it('filtering the list shows every group open, without changing what is remembered', async () => {
    localStorage.setItem(KEY, JSON.stringify(['Christian Life']));
    await goTo('#/topics');
    render(Topics, { active: true });
    await within(await screen.findByRole('complementary', { name: 'Topic list' })).findByRole('button', { name: /Missions/ });
    expect(within(list()).queryByRole('button', { name: /Hope/ })).toBeNull();
    await fireEvent.input(screen.getByRole('searchbox', { name: 'Filter topics' }), { target: { value: 'hop' } });
    expect(await within(list()).findByRole('button', { name: /Hope/ })).toBeTruthy();
    expect(header('Christian Life').getAttribute('aria-expanded')).toBe('true');
    expect((header('Christian Life') as HTMLButtonElement).disabled).toBe(true);
    await fireEvent.input(screen.getByRole('searchbox', { name: 'Filter topics' }), { target: { value: '' } });
    expect(header('Christian Life').getAttribute('aria-expanded')).toBe('false');
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual(['Christian Life']);
  });
});

describe('Settings › Topics', () => {
  it('renames a topic from its dialog', async () => {
    await goTo('#/settings/topics');
    render(TopicSettings, { active: true });
    await fireEvent.click(await screen.findByRole('button', { name: /^Hope/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Christian Hope')).toBeTruthy();
    await fireEvent.input(within(dialog).getByLabelText('Name'), { target: { value: 'Hope in God' } });
    await fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(api.v2.updateTopic).toHaveBeenCalledWith(1, { name: 'Hope in God', groupId: 10, description: null }));
  });

  it('closes an open topic dialog when a new vocabulary is applied (ids are handed out again)', async () => {
    await goTo('#/settings/topics');
    render(TopicSettings, { active: true });
    await fireEvent.click(await screen.findByRole('button', { name: /^Hope/ }));
    expect(await screen.findByRole('dialog')).toBeTruthy();
    const applied = { ...vocabulary(), appliedAt: '2026-12-05T10:00:00Z' };
    api.v2.listTopics.mockResolvedValue({ success: true, data: applied });
    invalidate();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    api.v2.listTopics.mockReset();
    // While the indexer runs the rows can't be opened at all
    indexer.running = true;
    await waitFor(() => expect(screen.getByRole('button', { name: /^Hope/ }).hasAttribute('disabled')).toBe(true));
  });

  it('review queue: reject and un-reject', async () => {
    await goTo('#/settings/topics');
    render(TopicSettings, { active: true });
    await fireEvent.click(await screen.findByRole('tab', { name: /Review/ }));
    expect(await screen.findByText('Lament')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'How Long?' }).getAttribute('href')).toBe('#/sermons?id=7');
    await fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(api.v2.rejectSuggestion).toHaveBeenCalledWith('Lament'));
    await fireEvent.click(screen.getByRole('button', { name: /Rejected/ }));
    await fireEvent.click(screen.getByRole('button', { name: 'Remove Stuff' }));
    await waitFor(() => expect(api.v2.unrejectSuggestion).toHaveBeenCalledWith('Stuff'));
  });

  it('shows the proposal and applies it through the indexer after confirming', async () => {
    curated = false;
    render(ConfirmHost);
    await goTo('#/settings/topics');
    render(TopicSettings, { active: true });
    // Not consolidated yet: opens on Consolidation
    expect(await screen.findByText('A warning about the proposal')).toBeTruthy();
    expect(screen.getByText(/One sermon each:/).closest('p')?.textContent).toContain('Grief');
    expect(screen.getByText('4 of 5')).toBeTruthy();

    await fireEvent.click(screen.getByRole('button', { name: 'Apply…' }));
    const confirmDialog = await screen.findByRole('alertdialog');
    expect(confirmDialog.textContent).toContain('backed up first');
    await fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(api.startIndexer).toHaveBeenCalledWith(expect.objectContaining({ applyTopics: true, enableClaudeIntegration: false })));
    expect(indexer.topicStep).toBe('apply');
  });

  it('proposing asks first and needs Claude', async () => {
    render(ConfirmHost);
    await goTo('#/settings/topics');
    render(TopicSettings, { active: true });
    await fireEvent.click(await screen.findByRole('tab', { name: /Consolidation/ }));
    await fireEvent.click(screen.getByRole('button', { name: 'Propose again' }));
    const confirmDialog = await screen.findByRole('alertdialog');
    expect(confirmDialog.textContent).toContain('one API call');
    await fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Propose topics' }));
    await waitFor(() => expect(api.startIndexer).toHaveBeenCalledWith(expect.objectContaining({ proposeTopics: true, enableClaudeIntegration: true })));
  });
});
