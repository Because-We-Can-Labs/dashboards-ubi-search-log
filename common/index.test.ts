/*
 * Copyright dashboards-ubi-search-log contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  clickStats,
  DEFAULT_GENERAL_SETTINGS,
  DEFAULT_INDICES,
  DEFAULT_JUDGE_SETTINGS,
  DEFAULT_SEGMENT_SETTINGS,
  judgePrompt,
  linearContributions,
  ltrRescoreOf,
  mean,
  meanReciprocalRank,
  median,
  ndcg,
  readGrades,
  readJevAnswers,
  scaleText,
  sourceValue,
  segmentSummaries,
  segmentThresholds,
  sessionJourney,
  toRelevance,
  validateGeneralSettings,
  validateIndices,
  validateJudgeSettings,
  validateSegmentSettings,
} from '.';

describe('validateGeneralSettings', () => {
  it('accepts defaults and date math, rejects the rest', () => {
    expect(validateGeneralSettings(DEFAULT_GENERAL_SETTINGS)).toEqual([]);
    expect(
      validateGeneralSettings({ default_range: 'now-7d', page_size: 100, ndcg_cutoff: 5 })
    ).toEqual([]);
    expect(
      validateGeneralSettings({ default_range: 'last week', page_size: 7, ndcg_cutoff: 0 })
    ).toHaveLength(3);
    expect(validateGeneralSettings({ ...DEFAULT_GENERAL_SETTINGS, ndcg_cutoff: 2.5 })).toHaveLength(
      1
    );
  });
});

describe('confidence threshold', () => {
  it('is checked for Jev only', () => {
    const bad = { ...DEFAULT_JUDGE_SETTINGS, enabled: true, min_confidence: 1.5 };
    expect(validateJudgeSettings(bad)).toEqual([]);
    expect(validateJudgeSettings({ ...bad, provider: 'typesafe', model: 'jev-1.14.0' })).toEqual([
      'confidence threshold must be between 0 and 1',
    ]);
  });
});

describe('scaleText', () => {
  it('lists the grades best first, one per line', () => {
    expect(scaleText('binary')).toBe(
      '1 (Relevant): the result answers the query\n0 (Not relevant): the result does not answer the query'
    );
    expect(
      scaleText('esci')
        .split('\n')
        .map((l) => l[0])
    ).toEqual(['3', '2', '1', '0']);
  });
});

describe('validateJudgeSettings', () => {
  it('ignores the fields of a disabled judge', () => {
    expect(validateJudgeSettings({ ...DEFAULT_JUDGE_SETTINGS, model: '', prompt: '' })).toEqual([]);
  });
  it('defaults are valid', () => {
    expect(validateJudgeSettings(DEFAULT_JUDGE_SETTINGS)).toEqual([]);
  });
  it('catches missing placeholders, model and document settings', () => {
    const errors = validateJudgeSettings({
      ...DEFAULT_JUDGE_SETTINGS,
      enabled: true,
      model: ' ',
      prompt: 'rate {query}',
      provider: 'openai',
      base_url: 'localhost',
    });
    expect(errors).toEqual([
      'model is required',
      'base URL must be an http(s) URL',
      'prompt must contain {results}',
      'prompt must contain {scale}',
    ]);
  });
});

describe('ndcg', () => {
  it('1 when already sorted by relevance', () => {
    expect(ndcg([3, 2, 0])).toBe(1);
  });
  it('matches a hand-computed value', () => {
    // gains [0, 7]: dcg = 7/log2(3), ideal = 7/log2(2) = 7
    expect(ndcg([0, 3])).toBeCloseTo(1 / Math.log2(3), 10);
  });
  it('unjudged counts as 0; null when nothing relevant or no results', () => {
    expect(ndcg([null, 1])).toBeCloseTo(1 / Math.log2(3), 10);
    expect(ndcg([0, null])).toBeNull();
    expect(ndcg([])).toBeNull();
  });
  it('@k truncates both dcg and ideal', () => {
    expect(ndcg([0, 3], 1)).toBe(0);
    expect(ndcg([3, 0, 2], 1)).toBe(1);
  });
  it('mean skips nulls', () => {
    expect(mean([1, null, 0])).toBe(0.5);
    expect(mean([null])).toBeNull();
  });
});

describe('clickStats', () => {
  it('no clicks', () => {
    expect(clickStats([])).toEqual({
      clicks: 0,
      top_click_rank: null,
      lowest_click_rank: null,
      rr: 0,
    });
  });
  it('top and lowest click rank, RR', () => {
    expect(clickStats([7, 2, 2])).toEqual({
      clicks: 3,
      top_click_rank: 2,
      lowest_click_rank: 7,
      rr: 0.5,
    });
  });
  it('ignores invalid positions', () => {
    expect(clickStats([0, NaN, 4]).top_click_rank).toBe(4);
  });
  it('MRR counts searches without clicks as 0', () => {
    expect(meanReciprocalRank([clickStats([1]), clickStats([])])).toBe(0.5);
    expect(meanReciprocalRank([])).toBeNull();
  });
});

describe('judging', () => {
  it('maps every scale onto 0-3', () => {
    expect([toRelevance(1, 'binary'), toRelevance(0, 'binary')]).toEqual([3, 0]);
    expect([0, 1, 2].map((g) => toRelevance(g, 'wands'))).toEqual([0, 2, 3]);
    expect([0, 1, 2, 3].map((g) => toRelevance(g, 'esci'))).toEqual([0, 1, 2, 3]);
  });

  it('fills the prompt', () => {
    const p = judgePrompt(DEFAULT_JUDGE_SETTINGS, 'vitamin d', ['title: a', 'title: b']);
    expect(p).toContain('A shopper searched for: vitamin d');
    expect(p).toContain('[1] title: a\n[2] title: b');
    expect(p).toContain('3 (Exact)');
    expect(p).not.toMatch(/\{(query|results|scale)\}/);
  });

  it('accepts exactly one grade on the scale per result', () => {
    const ok = {
      grades: [
        { result: 2, grade: 0, reason: 'no' },
        { result: 1, grade: 3, reason: 'yes' },
      ],
    };
    expect(readGrades(ok, 2, 'esci')).toEqual([
      { grade: 3, reason: 'yes' },
      { grade: 0, reason: 'no' },
    ]);
    expect(() => readGrades(ok, 3, 'esci')).toThrow('no grade for result 3');
    expect(() => readGrades(ok, 2, 'wands')).toThrow('not on the wands scale');
    expect(() => readGrades({ grades: [ok.grades[0], ok.grades[0]] }, 2, 'esci')).toThrow('twice');
    expect(() => readGrades({ grades: [{ result: 9, grade: 1 }] }, 2, 'esci')).toThrow('unknown');
    expect(() => readGrades('nope', 2, 'esci')).toThrow('no grades');
  });

  it('keeps Jev grades only at or above the threshold', () => {
    const answers = {
      r1: { choice: '3', probabilities: { '3': 0.9, '2': 0.1 } },
      r2: { choice: '1', probabilities: { '1': 0.4, '0': 0.35, '2': 0.25 } },
    };
    expect(readJevAnswers(answers, 2, 'esci', 0.5)).toEqual([
      { grade: 3, confidence: 0.9 },
      { grade: null, confidence: 0.4 },
    ]);
    expect(readJevAnswers(answers, 2, 'esci', 0).map((g) => g.grade)).toEqual([3, 1]);
    expect(() => readJevAnswers(answers, 3, 'esci', 0)).toThrow('result 3');
  });
});

describe('validateIndices', () => {
  it('takes names and read patterns, one plain name for judgments', () => {
    expect(validateIndices(DEFAULT_INDICES)).toEqual([]);
    expect(
      validateIndices({
        ...DEFAULT_INDICES,
        queries: 'ubi_queries-*',
        events: 'a,b',
        judgments: 'my_judgments',
      })
    ).toEqual([]);
    expect(
      validateIndices({ ...DEFAULT_INDICES, queries: 'UBI', events: '', judgments: 'j-*' })
    ).toHaveLength(3);
  });
  it('needs the documents index only while the judge is on', () => {
    expect(validateIndices(DEFAULT_INDICES, true)).toEqual([
      'documents index is required while the LLM judge is on',
    ]);
    expect(validateIndices({ ...DEFAULT_INDICES, docs_index: 'demo_products' }, true)).toEqual([]);
    expect(
      validateIndices({ ...DEFAULT_INDICES, docs_index: 'p', docs_fields: ' , ' }, true)
    ).toEqual(['at least one text field is required']);
  });
});

describe('query segments', () => {
  // ties at 50 and 20 searches: each frequency lands wholly in one segment
  const counts = [
    { freq: 50, queries: 2 },
    { freq: 20, queries: 3 },
    { freq: 5, queries: 4 },
    { freq: 1, queries: 30 },
  ];
  it('cuts at frequency values, ties staying together', () => {
    expect(segmentThresholds(counts, DEFAULT_SEGMENT_SETTINGS)).toEqual({
      t_head: 50,
      t_torso: 20,
    });
    const [head, torso, tail] = segmentSummaries(counts, DEFAULT_SEGMENT_SETTINGS);
    expect([head.queries, torso.queries, tail.queries]).toEqual([2, 3, 34]);
    expect(head.traffic_share).toBeCloseTo(100 / 210);
    expect(tail).toMatchObject({ freq_min: 1, freq_max: 5 });
  });
  it('rejects cuts out of order', () => {
    expect(validateSegmentSettings(DEFAULT_SEGMENT_SETTINGS)).toEqual([]);
    expect(validateSegmentSettings({ head: 60, torso: 40 })).toHaveLength(1);
    expect(validateSegmentSettings({ head: 0, torso: 50 })).toHaveLength(1);
  });
});

describe('LTR explanation', () => {
  const rescore = {
    window_size: 100,
    query: { rescore_query: { sltr: { model: 'm', params: { keywords: 'zinc' } } } },
  };

  it('finds the sltr rescore in the stored request, as a list or an object', () => {
    for (const r of [[rescore], rescore]) {
      expect(ltrRescoreOf(JSON.stringify({ query: {}, rescore: r }))).toEqual({
        model: 'm',
        params: { keywords: 'zinc' },
        rescore,
      });
    }
  });

  it('is null without an LTR model, or for a request that is not JSON', () => {
    expect(ltrRescoreOf(JSON.stringify({ query: { match_all: {} } }))).toBeNull();
    expect(
      ltrRescoreOf(JSON.stringify({ rescore: [{ query: { rescore_query: { match_all: {} } } }] }))
    ).toBeNull();
    expect(ltrRescoreOf('not json')).toBeNull();
  });

  it('splits a linear score into weight × value, unmatched features adding 0', () => {
    const f = linearContributions(
      { a: 2, b: 0.5 },
      [
        { name: 'a', value: 1.5 },
        { name: 'b', value: null },
      ],
      3
    );
    expect(f).toEqual([
      { name: 'a', value: 1.5, contribution: 3 },
      { name: 'b', value: null, contribution: 0 },
    ]);
  });

  it('refuses a split that does not add up to the score', () => {
    expect(() => linearContributions({ a: 2 }, [{ name: 'a', value: 1 }], 5)).toThrow(/add up/);
  });
});

describe('sourceValue', () => {
  it('reads literal keys, nested paths and dotted keys', () => {
    expect(sourceValue({ title: 'x' }, 'title')).toBe('x');
    expect(sourceValue({ product: { title: 'x' } }, 'product.title')).toBe('x');
    expect(sourceValue({ 'product.title': 'x' }, 'product.title')).toBe('x');
    expect(sourceValue({ 'a.b': { c: 1 } }, 'a.b.c')).toBe(1);
    expect(sourceValue({ product: { names: ['a', 'b'] } }, 'product.names')).toEqual(['a', 'b']);
    expect(sourceValue({ product: 'x' }, 'product.title')).toBeUndefined();
    expect(sourceValue({}, 'missing')).toBeUndefined();
    expect(sourceValue({ product: { id: 'p1' } }, 'product.toString')).toBeUndefined();
    expect(sourceValue({ product: { id: 'p1' } }, 'constructor')).toBeUndefined();
    expect(sourceValue({ product: { id: 'p1' } }, 'toString.name')).toBeUndefined();
    expect(sourceValue({ product: { toString: 'own' } }, 'product.toString')).toBe('own');
  });
});

describe('sessionJourney', () => {
  const q = (id: string, ts: string, hits?: string[]) => ({
    query_id: id,
    timestamp: `2019-01-01T00:00:0${ts}.000Z`,
    user_query: id,
    query_response_hit_ids: hits,
  });
  const ev = (action: string, ts: string, object?: string, queryId?: string, proxy = false) => ({
    action_name: action,
    timestamp: `2019-01-01T00:00:0${ts}.000Z`,
    query_id: queryId,
    event_attributes: {
      ...(object ? { object: { object_id: object } } : {}),
      ...(proxy ? { timestamp_origin: 'query_timestamp_proxy' } : {}),
    },
  });
  const queries = [q('q1', '1', ['a', 'b', 'c']), q('q2', '3'), q('q3', '5', ['b', 'c', 'd'])];
  const events = [
    ev('search', '1', undefined, 'q1'), // mirror of q1: not repeated in the timeline
    ev('click', '1', 'b', 'q1', true),
    ev('product_view', '2', 'b'),
    ev('purchase', '6', 'c'),
    ev('purchase', '6', 'x'),
    ev('purchase', '5', 'd'),
  ];
  const j = sessionJourney(queries, events);

  it('counts what each search adds', () => {
    expect(j.searches.map((s) => [s.results, s.clicks, s.new_products, s.seen_before])).toEqual([
      [3, 1, 3, 0],
      [null, 0, null, null], // no result list stored: unknown, not zero
      [3, 0, 1, 2],
    ]);
    expect(j.searches[2].overlap_previous).toBe(0.5); // compared with q1: q2 has no list
    expect(j.distinct_returned).toBe(4);
  });

  it('finds the searches before each purchase, and leaves ties open', () => {
    const by = Object.fromEntries(j.purchases.map((p) => [p.object_id, p]));
    expect([by.c.first_returned, by.c.last_returned]).toEqual([1, 3]);
    expect(by.x.first_returned).toBeNull();
    expect(by.d.first_returned).toBeNull(); // q3 has the same millisecond
    expect(by.d.tied).toEqual([3]);
  });

  it('counts result slots whose id could not be read', () => {
    const s = sessionJourney(
      [{ query_id: 'q', timestamp: 't', query_response_hit_ids: ['a', null] }],
      []
    ).searches[0];
    expect([s.results, s.new_products]).toEqual([2, 1]);
  });

  it('builds one timeline without the mirrored search event', () => {
    expect(j.timeline.map((t) => t.action)).toEqual([
      'search',
      'click',
      'product_view',
      'search',
      'search',
      'purchase',
      'purchase',
      'purchase',
    ]);
    expect(j.timeline[1]).toMatchObject({ search: 1, proxy_time: true });
  });
});

describe('median', () => {
  it('takes the middle value, or the mean of the middle two', () => {
    expect(median([])).toBeNull();
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });
});
