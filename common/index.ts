/*
 * Copyright dashboards-ubi-search-log contributors
 * SPDX-License-Identifier: Apache-2.0
 */

export const PLUGIN_ID = 'ubiSearchLog';
export const PLUGIN_NAME = 'UBI Search Log';
export const API_BASE = '/api/ubi_search_log';

export const JUDGE_PROVIDERS = ['anthropic', 'openai', 'typesafe'] as const;
export type JudgeProvider = (typeof JUDGE_PROVIDERS)[number];
// every provider takes an API key
export const KEYED_PROVIDERS = JUDGE_PROVIDERS;
export type KeyedProvider = JudgeProvider;
// used for any provider without a stored key
export const JUDGE_API_KEY_ENV = 'UBI_JUDGE_API_KEY';
/** Where a provider's key comes from; keys themselves never go back to the browser. */
export type KeySource = 'stored' | 'env' | null;
export type KeyStatus = Record<KeyedProvider, KeySource>;

export interface JudgeSettings {
  enabled: boolean;
  provider: JudgeProvider;
  model: string;
  base_url: string; // openai only: the OpenAI API or a compatible one (Ollama, vLLM…)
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
  model: 'claude-opus-5-5',
  base_url: 'https://api.openai.com/v1',
  scale: 'esci',
  prompt: DEFAULT_JUDGE_PROMPT,
  min_confidence: 0, // 0 keeps every grade; TypeSafe's docs route answers below 0.67 to a human
};

/** Problems that make the settings unusable, empty when they are fine. */
export function validateJudgeSettings(s: JudgeSettings): string[] {
  if (!s.enabled) return []; // a disabled judge is never used, and its fields are hidden
  const errors: string[] = [];
  if (!JUDGE_PROVIDERS.includes(s.provider)) errors.push(`unknown provider ${s.provider}`);
  if (!s.model.trim()) errors.push('model is required');
  if (s.provider === 'openai' && !/^https?:\/\/\S+$/.test(s.base_url))
    errors.push('base URL must be an http(s) URL');
  if (s.provider === 'typesafe' && !(s.min_confidence >= 0 && s.min_confidence <= 1))
    errors.push('confidence threshold must be between 0 and 1');
  if (!JUDGE_SCALE_IDS.includes(s.scale)) errors.push(`unknown scale ${s.scale}`);
  for (const p of ['{query}', '{results}', '{scale}'])
    if (!s.prompt.includes(p)) errors.push(`prompt must contain ${p}`);
  return errors;
}

export const docsFields = (s: Indices) =>
  s.docs_fields
    .split(',')
    .map((f) => f.trim())
    .filter(Boolean);

// ---- running the judge ----

/** What one judgment says about a result; relevance null = judged, but not confidently. */
export interface JudgmentInfo {
  relevance: number | null; // 0-3, the scale nDCG uses
  source: 'click' | 'llm';
  grade?: number | null; // llm: on its own scale
  scale?: JudgeScale;
  model?: string;
  reason?: string;
  confidence?: number;
}

export const maxGrade = (scale: JudgeScale) => JUDGE_SCALES[scale].grades[0].value;

/**
 * A grade as 0-3, the range of the click judgments, so nDCG can use both: binary 1 -> 3,
 * WANDS 1 -> 2 (1.5 rounded), ESCI unchanged.
 */
export const toRelevance = (grade: number, scale: JudgeScale) =>
  Math.round((grade * 3) / maxGrade(scale));

/** The results as the judge reads them: one numbered line each. */
export const resultsText = (texts: string[]) => texts.map((t, i) => `[${i + 1}] ${t}`).join('\n');

// appended to every LLM prompt; the structured-output schema below enforces it where supported
const ANSWER_FORMAT =
  '\n\nReturn JSON: {"grades": [{"result": <result number>, "grade": <grade number>, "reason": "<one sentence>"}]}, ' +
  'one entry for every result.';

/** The prompt with {query}, {results} and {scale} filled in. */
export const fillPrompt = (s: JudgeSettings, query: string, texts: string[]) =>
  s.prompt
    .split('{query}')
    .join(query)
    .split('{results}')
    .join(resultsText(texts))
    .split('{scale}')
    .join(scaleText(s.scale));

/** What an LLM judge is sent: the filled prompt plus the answer format. */
export const judgePrompt = (s: JudgeSettings, query: string, texts: string[]) =>
  fillPrompt(s, query, texts) + ANSWER_FORMAT;

export const JUDGE_OUTPUT_SCHEMA = {
  type: 'object',
  properties: {
    grades: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          result: { type: 'integer' },
          grade: { type: 'integer' },
          reason: { type: 'string' },
        },
        required: ['result', 'grade', 'reason'],
        additionalProperties: false,
      },
    },
  },
  required: ['grades'],
  additionalProperties: false,
};

export interface Graded {
  grade: number | null; // null: below the confidence threshold
  reason?: string;
  confidence?: number;
}

/**
 * Checks an LLM answer: exactly one grade from the scale for each of the n results.
 * Throws on anything else, so a bad answer judges nothing rather than something wrong.
 */
export function readGrades(answer: unknown, n: number, scale: JudgeScale): Graded[] {
  const allowed = new Set<number>(JUDGE_SCALES[scale].grades.map((g) => g.value));
  const grades = (answer as { grades?: unknown } | null)?.grades;
  if (!Array.isArray(grades)) throw new Error('answer has no grades list');
  const out: Array<Graded | undefined> = new Array(n).fill(undefined);
  for (const g of grades as Array<{ result?: unknown; grade?: unknown; reason?: unknown }>) {
    const r = g?.result;
    if (typeof r !== 'number' || !Number.isInteger(r) || r < 1 || r > n)
      throw new Error(`grade for unknown result ${String(r)}`);
    if (out[r - 1]) throw new Error(`result ${r} graded twice`);
    if (typeof g.grade !== 'number' || !allowed.has(g.grade))
      throw new Error(`result ${r}: grade ${String(g.grade)} is not on the ${scale} scale`);
    out[r - 1] = { grade: g.grade, reason: typeof g.reason === 'string' ? g.reason : undefined };
  }
  const missing = out.findIndex((g) => !g);
  if (missing >= 0) throw new Error(`no grade for result ${missing + 1}`);
  return out as Graded[];
}

/**
 * Reads TypeSafe Jev choice answers r1..rn (options are the grade values as strings).
 * The probability of the chosen grade is its confidence; below minConfidence -> null grade.
 */
export function readJevAnswers(
  answers: unknown,
  n: number,
  scale: JudgeScale,
  minConfidence: number
): Graded[] {
  const allowed = new Set<number>(JUDGE_SCALES[scale].grades.map((g) => g.value));
  const out: Graded[] = [];
  for (let i = 1; i <= n; i++) {
    const a = (answers as Record<string, unknown> | null)?.[`r${i}`] as
      { choice?: unknown; probabilities?: Record<string, unknown> } | undefined;
    const grade = Number(a?.choice);
    const p = a?.probabilities?.[String(a?.choice)];
    if (!allowed.has(grade) || typeof p !== 'number')
      throw new Error(`no usable answer for result ${i}`);
    out.push({ grade: p >= minConfidence ? grade : null, confidence: p });
  }
  return out;
}

/** Which search results the judge looks at: the list page's filters. */
export interface SearchFilters {
  q: string;
  client: string;
  from: string;
  to: string;
  segment: Segment | ''; // '' = all
}

export interface UnjudgedCount {
  pairs: number; // distinct (query, result) pairs with no judgment and a document to judge
  queries: number;
  searches: number; // searches scanned
  no_document: number; // unjudged pairs whose result is not in the documents index: skipped
}

/** One graded (query, result) pair, shown in the judge popup as it comes in. */
export interface JudgedItem {
  query: string;
  document: string; // the text the judge was shown
  grade: number | null; // null: below the confidence threshold
  label: string; // the grade's name on the scale
  reason: string;
}

export interface JudgeRunResult {
  judged: number;
  uncertain: number; // jev below the threshold: stored, stays unjudged
  failed: number;
  remaining: number;
  errors: string[];
  items: JudgedItem[]; // the stored ones, in order
}

export const gradeLabel = (scale: JudgeScale, grade: number | null) =>
  grade == null
    ? 'Uncertain'
    : (JUDGE_SCALES[scale].grades.find((g) => g.value === grade)?.label ?? String(grade));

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

/** Where UBI's data is; the defaults are the names the UBI plugin creates. */
export interface Indices {
  queries: string;
  events: string;
  judgments: string; // written by compute_judgments.py and the LLM judge
  // the product catalog the LLM judge reads each result's text from: the index, the field
  // holding UBI's object id (_id for the document id) and the fields it is shown
  docs_index: string;
  docs_id_field: string;
  docs_fields: string; // comma-separated
}

export const DEFAULT_INDICES: Indices = {
  queries: 'ubi_queries',
  events: 'ubi_events',
  judgments: 'ubi_judgments',
  docs_index: '',
  docs_id_field: '_id',
  docs_fields: 'title,description',
};

/** judgeOn: the LLM judge needs the documents index, unused otherwise. */
export function validateIndices(s: Indices, judgeOn = false): string[] {
  const errors: string[] = [];
  // read-only indices may be patterns or lists (ubi_queries-*); judgments is written to
  const readable = /^[a-z0-9][a-z0-9._*,-]*$/;
  if (!readable.test(s.queries)) errors.push('queries index: lowercase name or pattern');
  if (!readable.test(s.events)) errors.push('events index: lowercase name or pattern');
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(s.judgments))
    errors.push('judgments index: one lowercase index name, no pattern');
  if (s.docs_index && !readable.test(s.docs_index))
    errors.push('documents index: lowercase name or pattern');
  if (judgeOn && !s.docs_index)
    errors.push('documents index is required while the LLM judge is on');
  if (!s.docs_id_field.trim()) errors.push('id field is required');
  if (judgeOn && !docsFields(s).length) errors.push('at least one text field is required');
  return errors;
}

/**
 * Query segments: rank queries by how often they were searched;
 * head is the top `head` % of all searches, torso the next `torso` %, tail the rest.
 */
export interface SegmentSettings {
  head: number; // percent of all searches
  torso: number; // percent of all searches, after the head
}

export const DEFAULT_SEGMENT_SETTINGS: SegmentSettings = { head: 33, torso: 34 };

export const SEGMENTS = ['head', 'torso', 'tail'] as const;
export type Segment = (typeof SEGMENTS)[number];

export function validateSegmentSettings(s: SegmentSettings): string[] {
  return Number.isFinite(s.head) &&
    Number.isFinite(s.torso) &&
    s.head > 0 &&
    s.torso > 0 &&
    s.head + s.torso < 100
    ? []
    : ['head and torso shares must be above 0% and leave some for the tail (sum below 100%)'];
}

/** How many queries were searched exactly `freq` times. */
export interface FrequencyCount {
  freq: number;
  queries: number;
}

export interface SegmentSummary {
  segment: Segment;
  freq_min: number | null;
  freq_max: number | null;
  queries: number;
  query_share: number;
  traffic_share: number;
}

/**
 * Frequency thresholds: a query is head when searched >= t_head times, torso when >= t_torso.
 * Queries with the same frequency always share a segment, so a segment can be empty.
 */
export function segmentThresholds(counts: FrequencyCount[], s: SegmentSettings) {
  const byFreq = [...counts].sort((a, b) => b.freq - a.freq);
  const total = byFreq.reduce((n, c) => n + c.freq * c.queries, 0);
  let sum = 0;
  const cumulative = byFreq.map((c) => ({
    freq: c.freq,
    share: (sum += c.freq * c.queries) / total,
  }));
  // the highest frequency at which the share from the top reaches the cut
  const at = (cut: number) => cumulative.find((c) => c.share >= cut / 100)?.freq ?? 0;
  return { t_head: at(s.head), t_torso: at(s.head + s.torso) };
}

export const segmentOf = (freq: number, t: { t_head: number; t_torso: number }): Segment =>
  freq >= t.t_head ? 'head' : freq >= t.t_torso ? 'torso' : 'tail';

export function segmentSummaries(counts: FrequencyCount[], s: SegmentSettings): SegmentSummary[] {
  const t = segmentThresholds(counts, s);
  const queries = counts.reduce((n, c) => n + c.queries, 0);
  const traffic = counts.reduce((n, c) => n + c.freq * c.queries, 0);
  return SEGMENTS.map((segment) => {
    const mine = counts.filter((c) => segmentOf(c.freq, t) === segment);
    const q = mine.reduce((n, c) => n + c.queries, 0);
    const f = mine.map((c) => c.freq);
    return {
      segment,
      freq_min: f.length ? Math.min(...f) : null,
      freq_max: f.length ? Math.max(...f) : null,
      queries: q,
      query_share: queries ? q / queries : 0,
      traffic_share: traffic ? mine.reduce((n, c) => n + c.freq * c.queries, 0) / traffic : 0,
    };
  });
}

export interface FrequencyResponse {
  counts: FrequencyCount[];
  approximate: boolean; // more distinct queries than were counted
}

export interface Settings {
  general: GeneralSettings;
  indices: Indices;
  segments: SegmentSettings;
  judge: JudgeSettings;
}

export interface SettingsResponse extends Settings {
  api_keys: KeyStatus;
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
  segment: Segment; // over the list's time range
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
  search: Omit<SearchRow, 'segment'>;
  query: string; // the DSL the application sent, as stored by UBI
  hit_ids: Array<string | null>; // null when object_id_field isn't a _source field
  judgments: Array<JudgmentInfo | null>; // per hit, same order as hit_ids
  events: UbiEvent[];
}
