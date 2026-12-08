/*
 * Copyright dashboards-ubi-search-log contributors
 * SPDX-License-Identifier: Apache-2.0
 */

export const PLUGIN_ID = 'ubiSearchLog';
export const PLUGIN_NAME = 'UBI Search Log';
export const API_BASE = '/api/ubi_search_log';

export const JUDGE_PROVIDERS = ['anthropic', 'bedrock', 'openai', 'typesafe'] as const;
export type JudgeProvider = (typeof JUDGE_PROVIDERS)[number];
// the judge's API key is never stored or sent to the browser: Dashboards reads it from this env var
export const JUDGE_API_KEY_ENV = 'UBI_JUDGE_API_KEY';

export interface JudgeSettings {
  enabled: boolean;
  provider: JudgeProvider;
  model: string;
  base_url: string; // openai-compatible endpoints only
  region: string; // bedrock only
  scale: JudgeScale;
  prompt: string; // {query}, {results} and {scale} are filled in per search
  // typesafe (Jev) only: a grade whose probability is below this leaves the result unjudged
  min_confidence: number;
}

export interface Grade {
  value: number;
  label: string;
  meaning: string;
}

/** Grading scales the judge can use, best grade first. */
export const JUDGE_SCALES = {
  binary: {
    name: 'Binary (0–1)',
    grades: [
      { value: 1, label: 'Relevant', meaning: 'the result answers the query' },
      { value: 0, label: 'Not relevant', meaning: 'the result does not answer the query' },
    ],
  },
  // Wayfair ANnotation DataSet (WANDS)
  wands: {
    name: 'WANDS (0–2)',
    grades: [
      { value: 2, label: 'Exact', meaning: 'fully matches what the query asks for' },
      {
        value: 1,
        label: 'Partial',
        meaning: 'matches part of the query but misses something it asks for',
      },
      { value: 0, label: 'Irrelevant', meaning: 'does not match the query' },
    ],
  },
  // Amazon Shopping Queries dataset (ESCI)
  esci: {
    name: 'ESCI (0–3)',
    grades: [
      { value: 3, label: 'Exact', meaning: 'the product is what the shopper asked for' },
      { value: 2, label: 'Substitute', meaning: 'not exactly it, but could replace it' },
      {
        value: 1,
        label: 'Complement',
        meaning: 'goes with what they asked for, like an accessory',
      },
      { value: 0, label: 'Irrelevant', meaning: 'unrelated to the request' },
    ],
  },
} as const satisfies Record<string, { name: string; grades: readonly Grade[] }>;
export type JudgeScale = keyof typeof JUDGE_SCALES;
export const JUDGE_SCALE_IDS = Object.keys(JUDGE_SCALES) as JudgeScale[];

/** The scale as prompt text, one grade per line: "3 (Exact): the product is …". */
export const scaleText = (scale: JudgeScale) =>
  JUDGE_SCALES[scale].grades.map((g) => `${g.value} (${g.label}): ${g.meaning}`).join('\n');

export const DEFAULT_JUDGE_PROMPT = `A shopper searched for: {query}

These are the results the shop returned, in order:
{results}

Grade every result with one of these grades, given as its number:
{scale}

Answer with one grade per result, in the order given, and a short justification for each.`;

export const DEFAULT_JUDGE_SETTINGS: JudgeSettings = {
  enabled: false,
  provider: 'anthropic',
  model: 'claude-sonnet-5-5',
  base_url: '',
  region: 'us-east-1',
  scale: 'esci',
  prompt: DEFAULT_JUDGE_PROMPT,
  min_confidence: 0, // 0 keeps every grade; TypeSafe's docs route answers below 0.67 to a human
};

/** Problems that make the settings unusable, empty when they are fine. */
export function validateJudgeSettings(s: JudgeSettings): string[] {
  const errors: string[] = [];
  if (!JUDGE_PROVIDERS.includes(s.provider)) errors.push(`unknown provider ${s.provider}`);
  if (!s.model.trim()) errors.push('model is required');
  if (s.provider === 'openai' && !/^https?:\/\/\S+$/.test(s.base_url))
    errors.push('base URL must be an http(s) URL');
  if (s.provider === 'bedrock' && !/^[a-z]{2}(-[a-z]+)+-\d$/.test(s.region))
    errors.push('region looks wrong (e.g. eu-west-1)');
  if (!(s.min_confidence >= 0 && s.min_confidence <= 1))
    errors.push('confidence threshold must be between 0 and 1');
  if (!JUDGE_SCALE_IDS.includes(s.scale)) errors.push(`unknown scale ${s.scale}`);
  for (const p of ['{query}', '{results}', '{scale}'])
    if (!s.prompt.includes(p)) errors.push(`prompt must contain ${p}`);
  return errors;
}

export const PAGE_SIZES = [25, 50, 100] as const;

export interface GeneralSettings {
  default_range: string; // start of the default time range, date math like now-30d
  page_size: number; // rows per page the list opens with
  ndcg_cutoff: number; // nDCG counts only the top this many results
}

export const DEFAULT_GENERAL_SETTINGS: GeneralSettings = {
  default_range: 'now-30d',
  page_size: 50,
  ndcg_cutoff: 10,
};

export function validateGeneralSettings(s: GeneralSettings): string[] {
  const errors: string[] = [];
  if (!/^now(-\d+[smhdwMy])?$/.test(s.default_range))
    errors.push('default time range must look like now-30d');
  if (!(PAGE_SIZES as readonly number[]).includes(s.page_size))
    errors.push(`rows per page must be one of ${PAGE_SIZES.join(', ')}`);
  if (!Number.isInteger(s.ndcg_cutoff) || s.ndcg_cutoff < 1 || s.ndcg_cutoff > 100)
    errors.push('nDCG cutoff must be a whole number from 1 to 100');
  return errors;
}

export interface Settings {
  general: GeneralSettings;
  judge: JudgeSettings;
}

export interface SettingsResponse extends Settings {
  api_key_configured: boolean; // whether UBI_JUDGE_API_KEY is set in Dashboards' environment
}

export interface ClickStats {
  clicks: number;
  top_click_rank: number | null; // best (lowest) clicked position
  lowest_click_rank: number | null;
  rr: number; // 1 / top_click_rank, 0 when nothing was clicked
}

/**
 * Click metrics for one search from the positions of its click events.
 * shortcut: assumes 1-based position.ordinal (rank 1 = top); if your UBI client
 * sends 0-based ordinals, add 1 here.
 */
export function clickStats(positions: number[]): ClickStats {
  const valid = positions.filter((p) => Number.isFinite(p) && p > 0);
  if (!valid.length) return { clicks: 0, top_click_rank: null, lowest_click_rank: null, rr: 0 };
  const top = Math.min(...valid);
  return {
    clicks: valid.length,
    top_click_rank: top,
    lowest_click_rank: Math.max(...valid),
    rr: 1 / top,
  };
}

/** Mean of reciprocal ranks; searches without clicks count as 0. */
export function meanReciprocalRank(stats: ClickStats[]): number | null {
  return stats.length ? stats.reduce((s, x) => s + x.rr, 0) / stats.length : null;
}

/**
 * Normalized discounted cumulative gain of a ranked list of relevance labels
 * (Järvelin & Kekäläinen), using exponential gain 2^label - 1 and a log2(rank + 1)
 * discount with ranks from 1. The ideal is the same labels sorted best first;
 * a missing label counts as 0. Returns null when there is nothing to normalize:
 * an empty list, or no label above 0.
 */
export function ndcg(relevances: Array<number | null>, k?: number): number | null {
  if (!relevances.length) return null;
  const gain = (label: number | null) => 2 ** (label ?? 0) - 1;
  const discounted = (gains: number[]) =>
    gains.slice(0, k).reduce((total, g, index) => total + g / Math.log2(index + 1 + 1), 0); // rank = index + 1
  const shown = relevances.map(gain);
  const best = discounted([...shown].sort((x, y) => y - x));
  return best > 0 ? discounted(shown) / best : null;
}

/** Mean of the non-null values, null when there are none. */
export function mean(values: Array<number | null>): number | null {
  const v = values.filter((x): x is number => x != null);
  return v.length ? v.reduce((s, x) => s + x, 0) / v.length : null;
}

export interface Ndcgs {
  ndcg: number | null; // at the configured cutoff
  judged: number; // results that have a judgment
}

export interface SearchRow extends ClickStats, Ndcgs {
  query_id: string;
  user_query: string;
  client_id: string;
  application: string;
  timestamp: string;
  results: number;
  actions: Record<string, number>; // event counts by action_name
}

export interface SearchListResponse {
  total: number;
  searches: SearchRow[];
  page_mrr: number | null;
  page_ndcg: number | null;
}

export interface UbiEvent {
  action_name: string;
  timestamp: string;
  message?: string;
  event_attributes?: {
    object?: { object_id?: string; name?: string };
    position?: { ordinal?: number };
  };
}

export interface SearchDetailResponse {
  search: SearchRow;
  query: string; // the DSL the application sent, as stored by UBI
  hit_ids: Array<string | null>; // null when object_id_field isn't a _source field
  relevance: Array<number | null>; // judgment per hit, same order as hit_ids
  events: UbiEvent[];
}
