/*
 * Copyright dashboards-ubi-search-log contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  clickStats,
  DEFAULT_GENERAL_SETTINGS,
  DEFAULT_JUDGE_SETTINGS,
  mean,
  meanReciprocalRank,
  ndcg,
  validateGeneralSettings,
  scaleText,
  validateJudgeSettings,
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
  it('defaults are valid', () => {
    expect(validateJudgeSettings(DEFAULT_JUDGE_SETTINGS)).toEqual([]);
  });
  it('catches missing placeholders, model, bad URL and region', () => {
    const errors = validateJudgeSettings({
      ...DEFAULT_JUDGE_SETTINGS,
      model: ' ',
      prompt: 'rate {query}',
      provider: 'openai',
      base_url: 'localhost',
      min_confidence: 1.5,
    });
    expect(errors).toEqual([
      'model is required',
      'base URL must be an http(s) URL',
      'confidence threshold must be between 0 and 1',
      'prompt must contain {results}',
      'prompt must contain {scale}',
    ]);
    expect(
      validateJudgeSettings({ ...DEFAULT_JUDGE_SETTINGS, provider: 'bedrock', region: 'europe' })
    ).toHaveLength(1);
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
