/*
 * Copyright dashboards-ubi-search-log contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { createHash } from 'crypto';
import { schema } from '@osd/config-schema';
import { IRouter, OpenSearchClient } from '../../../src/core/server';
import { judgeResults } from './judge';
import {
  API_BASE,
  clickStats,
  DEFAULT_GENERAL_SETTINGS,
  DEFAULT_INDICES,
  DEFAULT_JUDGE_SETTINGS,
  DEFAULT_SEGMENT_SETTINGS,
  docsFields,
  sourceValue,
  FrequencyCount,
  FrequencyResponse,
  GeneralSettings,
  Graded,
  gradeLabel,
  Indices,
  JUDGE_API_KEY_ENV,
  JudgeRunResult,
  JudgeSettings,
  JudgmentInfo,
  KEYED_PROVIDERS,
  KeyedProvider,
  KeyStatus,
  LtrExplanationResponse,
  LtrFeature,
  LtrResponse,
  ltrSplitter,
  ltrRescoreOf,
  mean,
  meanReciprocalRank,
  median,
  ndcg,
  SearchDetailResponse,
  SearchFilters,
  SearchListResponse,
  SearchRow,
  Segment,
  segmentOf,
  SegmentSettings,
  segmentThresholds,
  Settings,
  SettingsResponse,
  toRelevance,
  UbiEvent,
  UnjudgedCount,
  validateGeneralSettings,
  validateIndices,
  validateJudgeSettings,
  validateSegmentSettings,
  SessionDetailResponse,
  SessionEvent,
  sessionJourney,
  SessionListResponse,
  SessionQueryDoc,
  SessionRow,
} from '../common';

const ORDINAL = 'event_attributes.position.ordinal';

// the parts of OpenSearch responses these routes read
interface LtrStoreModel {
  name: string;
  model: {
    feature_set: { name: string; features: Array<{ name: string }> };
    model: {
      type: string;
      definition: unknown; // linear: { feature: weight }
      feature_normalizers?: Record<string, unknown>;
    };
  };
}
interface Hits<T> {
  hits: { total: { value: number }; hits: Array<{ _source: T }> };
}
interface Bucket<K = string> {
  key: K;
  doc_count: number;
}
interface EventAggs {
  aggregations: {
    q: {
      buckets: Array<
        Bucket & {
          clicks: { pos: { buckets: Array<Bucket<number>> } };
          actions: { buckets: Bucket[] };
        }
      >;
    };
  };
}
interface Judgment extends Omit<JudgmentInfo, 'source'> {
  user_query: string;
  object_id: string;
  source?: string; // anything but 'llm' (none, or 'click' in older docs) reads as manual
}

/** The HTTP status of an OpenSearch client error, 500 for anything else. */
function statusOf(e: unknown): number {
  const code = (e as { statusCode?: unknown } | null)?.statusCode;
  return typeof code === 'number' ? code : 500;
}
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

// OpenSearchClient (an Omit<> of the client) loses search()'s response generic, so the
// response types are declared where the responses are received
async function searchHits<T>(
  client: OpenSearchClient,
  index: string,
  body: Record<string, unknown>
) {
  const res: { body: Hits<T> } = await client.search({ index, body });
  return res.body.hits;
}

type Judgments = Map<string, Map<string, JudgmentInfo>>;

/**
 * user_query -> object_id -> judgment; empty when the index doesn't exist yet.
 * A manual judgment wins over an LLM one for the same result: a person decided it.
 */
async function loadJudgments(
  client: OpenSearchClient,
  ix: Indices,
  userQueries: string[],
  complete = false
) {
  const out: Judgments = new Map();
  const queries = [...new Set(userQueries)];
  if (!queries.length) return out;
  try {
    // shortcut: one page of 10000; fine for demo data, page with search_after for more
    const hits = await searchHits<Judgment>(client, ix.judgments, {
      size: 10000,
      query: { terms: { user_query: queries } },
    });
    // the judge must see every judgment, or it would pay to judge known results again
    if (complete && hits.hits.length === 10000)
      throw new Error('more than 10000 judgments for these searches: narrow the filters');
    for (const { _source: j } of hits.hits) {
      const forQuery = out.get(j.user_query) ?? new Map<string, JudgmentInfo>();
      const { user_query: _q, object_id: _o, source, ...rest } = j;
      const info: JudgmentInfo = { ...rest, source: source === 'llm' ? 'llm' : 'manual' };
      if (forQuery.get(j.object_id)?.source !== 'manual') forQuery.set(j.object_id, info);
      out.set(j.user_query, forQuery);
    }
  } catch (e) {
    if (statusOf(e) !== 404) throw e;
  }
  return out;
}

const judgmentsOf = (doc: QueryDoc, judgments: Judgments) => {
  const j = judgments.get(doc.user_query ?? '');
  return (doc.query_response_hit_ids ?? []).map(
    (id) => (id != null ? j?.get(id) : undefined) ?? null
  );
};

const relevances = (doc: QueryDoc, judgments: Judgments) =>
  judgmentsOf(doc, judgments).map((j) => j?.relevance ?? null);

interface QueryDoc {
  query_id: string;
  user_query?: string;
  client_id?: string;
  application?: string;
  timestamp: string;
  query?: string;
  query_response_hit_ids?: Array<string | null>; // null when object_id_field isn't a _source field
}

/** The list page's filters as an OpenSearch bool filter on ubi_queries. */
function searchFilter({ q, client, from, to }: SearchFilters) {
  const filter: object[] = [{ range: { timestamp: { gte: from, lte: to } } }];
  if (q) filter.push({ prefix: { user_query: { value: q, case_insensitive: true } } });
  if (client) filter.push({ term: { client_id: client } });
  return filter;
}

interface EventSummary {
  positions: number[];
  actions: Record<string, number>;
}

/** Click positions and action counts per query_id, in one aggregation. */
async function summarizeEvents(client: OpenSearchClient, ix: Indices, queryIds: string[]) {
  const out = new Map<string, EventSummary>();
  if (!queryIds.length) return out;
  const { body }: { body: EventAggs } = await client.search({
    index: ix.events,
    body: {
      size: 0,
      query: { terms: { query_id: queryIds } },
      aggs: {
        q: {
          terms: { field: 'query_id', size: queryIds.length },
          aggs: {
            // clicks only: carts and purchases happen at the same positions
            clicks: {
              filter: { term: { action_name: 'click' } },
              aggs: { pos: { terms: { field: ORDINAL, size: 1000 } } },
            },
            actions: { terms: { field: 'action_name', size: 50 } },
          },
        },
      },
    },
  });
  for (const b of body.aggregations.q.buckets) {
    const positions: number[] = [];
    for (const p of b.clicks.pos.buckets)
      for (let i = 0; i < p.doc_count; i++) positions.push(Number(p.key));
    const actions: Record<string, number> = {};
    for (const a of b.actions.buckets) actions[a.key] = a.doc_count;
    out.set(b.key, { positions, actions });
  }
  return out;
}

function toRow(
  doc: QueryDoc,
  ev: EventSummary | undefined,
  rel: Array<number | null>,
  cutoff: number
): Omit<SearchRow, 'segment'> {
  return {
    ndcg: ndcg(rel, cutoff),
    judged: rel.filter((r) => r != null).length,
    query_id: doc.query_id,
    user_query: doc.user_query ?? '',
    client_id: doc.client_id ?? '',
    application: doc.application ?? '',
    timestamp: doc.timestamp,
    results: doc.query_response_hit_ids?.length ?? 0,
    actions: ev?.actions ?? {},
    ...clickStats(ev?.positions ?? []),
    // all click events, also those without a usable position (those only skip the click ranks and RR)
    clicks: ev?.actions.click ?? 0,
  };
}

const SETTINGS_INDEX = 'ubi_search_log_settings';

/** One doc per section; a section never saved reads as its defaults. */
const segmentSchema = schema.oneOf(
  [schema.literal(''), schema.literal('head'), schema.literal('torso'), schema.literal('tail')],
  { defaultValue: '' }
);

const eventSchema = schema.string({ defaultValue: '', maxLength: 200 });

interface FrequencyAggs {
  aggregations?: {
    q: { buckets: Array<{ key: string; doc_count: number }>; sum_other_doc_count: number };
  };
}

async function readSection<T extends object>(
  client: OpenSearchClient,
  id: string,
  defaults: T
): Promise<T> {
  try {
    const { body }: { body: { _source: Partial<T> } } = await client.get({
      index: SETTINGS_INDEX,
      id,
    });
    // only the fields defaults knows: a field removed from the plugin may still be stored,
    // and sending it back with the next save would fail validation
    const out = { ...defaults };
    for (const k of Object.keys(defaults) as Array<keyof T>)
      if (body._source[k] !== undefined) out[k] = body._source[k] as T[keyof T];
    return out;
  } catch (e) {
    if (statusOf(e) === 404) return defaults; // nothing saved yet, or no index yet
    throw e;
  }
}

const readGeneral = (client: OpenSearchClient) =>
  readSection<GeneralSettings>(client, 'general', DEFAULT_GENERAL_SETTINGS);

const readSegments = (client: OpenSearchClient) =>
  readSection<SegmentSettings>(client, 'segments', DEFAULT_SEGMENT_SETTINGS);

const readIndices = (client: OpenSearchClient) =>
  readSection<Indices>(client, 'indices', DEFAULT_INDICES);

async function readSettings(client: OpenSearchClient): Promise<Settings> {
  return {
    general: await readGeneral(client),
    indices: await readIndices(client),
    segments: await readSegments(client),
    judge: await readSection<JudgeSettings>(client, 'judge', DEFAULT_JUDGE_SETTINGS),
  };
}

// stored keys sit in their own settings doc; nothing here ever returns them, only KeyStatus
const KEYS_ID = 'api_keys';
type StoredKeys = Partial<Record<KeyedProvider, string>>;
const NO_KEYS: StoredKeys = { anthropic: undefined, openai: undefined, typesafe: undefined };
const readStoredKeys = (client: OpenSearchClient) =>
  readSection<StoredKeys>(client, KEYS_ID, NO_KEYS);

async function keyStatus(client: OpenSearchClient): Promise<KeyStatus> {
  const stored = await readStoredKeys(client);
  const env = Boolean(process.env[JUDGE_API_KEY_ENV]);
  const status = {} as KeyStatus;
  for (const p of KEYED_PROVIDERS) status[p] = stored[p] ? 'stored' : env ? 'env' : null;
  return status;
}

const settingsResponse = async (
  client: OpenSearchClient,
  settings: Settings
): Promise<SettingsResponse> => ({
  ...settings,
  api_keys: await keyStatus(client),
});

export function defineRoutes(router: IRouter) {
  router.get(
    { path: `${API_BASE}/settings`, validate: false },
    async (context, request, response) => {
      try {
        const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
        return response.ok({ body: await settingsResponse(os, await readSettings(os)) });
      } catch (e) {
        return response.customError({ statusCode: statusOf(e), body: { message: messageOf(e) } });
      }
    }
  );

  router.put(
    {
      path: `${API_BASE}/settings`,
      validate: {
        body: schema.object({
          general: schema.object({
            default_range: schema.string({ maxLength: 20 }),
            // literals spelled out: schema.oneOf needs a tuple; validateGeneralSettings checks PAGE_SIZES too
            page_size: schema.oneOf([schema.literal(25), schema.literal(50), schema.literal(100)]),
            ndcg_cutoff: schema.number({ min: 1, max: 100 }),
          }),
          segments: schema.object({
            head: schema.number(),
            torso: schema.number(),
          }),
          indices: schema.object({
            queries: schema.string({ maxLength: 255 }),
            events: schema.string({ maxLength: 255 }),
            judgments: schema.string({ maxLength: 255 }),
            docs_index: schema.string({ maxLength: 255 }),
            docs_id_field: schema.string({ maxLength: 255 }),
            docs_fields: schema.string({ maxLength: 1000 }),
          }),
          judge: schema.object({
            enabled: schema.boolean(),
            provider: schema.oneOf([
              schema.literal('anthropic'),
              schema.literal('openai'),
              schema.literal('typesafe'),
            ]),
            model: schema.string({ maxLength: 200 }),
            base_url: schema.string({ maxLength: 500 }),
            scale: schema.oneOf([
              schema.literal('binary'),
              schema.literal('wands'),
              schema.literal('esci'),
            ]),
            prompt: schema.string({ maxLength: 20000 }),
            min_confidence: schema.number({ min: 0, max: 1 }),
          }),
        }),
      },
    },
    async (context, request, response) => {
      const settings: Settings = request.body;
      const errors = [
        ...validateGeneralSettings(settings.general),
        ...validateIndices(settings.indices, settings.judge.enabled),
        ...validateSegmentSettings(settings.segments),
        ...validateJudgeSettings(settings.judge),
      ];
      if (errors.length) return response.badRequest({ body: { message: errors.join('; ') } });
      try {
        const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
        for (const [id, body] of Object.entries(settings)) {
          await os.index({ index: SETTINGS_INDEX, id, body, refresh: 'wait_for' });
        }
        return response.ok({ body: await settingsResponse(os, settings) });
      } catch (e) {
        return response.customError({ statusCode: statusOf(e), body: { message: messageOf(e) } });
      }
    }
  );

  const keyParams = schema.object({
    provider: schema.oneOf([
      schema.literal('anthropic'),
      schema.literal('openai'),
      schema.literal('typesafe'),
    ]),
  });

  // write-only: set (value) or remove (no value) one provider's key, answer with KeyStatus only
  async function setKey(os: OpenSearchClient, provider: KeyedProvider, value?: string) {
    const stored = await readStoredKeys(os);
    if (value) stored[provider] = value;
    else delete stored[provider];
    await os.index({ index: SETTINGS_INDEX, id: KEYS_ID, body: stored, refresh: 'wait_for' });
    return keyStatus(os);
  }

  router.put(
    {
      path: `${API_BASE}/api_keys/{provider}`,
      validate: {
        params: keyParams,
        body: schema.object({ api_key: schema.string({ minLength: 1, maxLength: 2000 }) }),
      },
    },
    async (context, request, response) => {
      try {
        const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
        const status = await setKey(os, request.params.provider, request.body.api_key.trim());
        return response.ok({ body: status });
      } catch (e) {
        return response.customError({ statusCode: statusOf(e), body: { message: messageOf(e) } });
      }
    }
  );

  router.delete(
    { path: `${API_BASE}/api_keys/{provider}`, validate: { params: keyParams } },
    async (context, request, response) => {
      try {
        const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
        const status = await setKey(os, request.params.provider);
        return response.ok({ body: status });
      } catch (e) {
        return response.customError({ statusCode: statusOf(e), body: { message: messageOf(e) } });
      }
    }
  );

  // the LTR tab: shown only when opensearch-ltr is installed
  router.get({ path: `${API_BASE}/ltr`, validate: false }, async (context, request, response) => {
    const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
    try {
      const { body: plugins }: { body: Array<{ component: string }> } = await os.cat.plugins({
        format: 'json',
        h: 'component',
      });
      const out: LtrResponse = { installed: false, models: [] };
      if (plugins.some((p) => p.component === 'opensearch-ltr')) {
        out.installed = true;
        // shortcut: first 1000 models of the default store, enough for any real feature store
        const { body } = await os.transport.request({
          method: 'GET',
          path: '/_ltr/_model',
          querystring: { size: 1000 },
        });
        out.models = (body as Hits<LtrStoreModel>).hits.hits.map(({ _source: m }) => ({
          name: m.name,
          feature_set: m.model.feature_set.name,
          features: m.model.feature_set.features.map((f) => f.name),
          type: m.model.model.type,
        }));
      }
      return response.ok({ body: out });
    } catch (e) {
      return response.customError({ statusCode: statusOf(e), body: { message: messageOf(e) } });
    }
  });

  // the details view's LTR section: the stored rescore replayed on the result documents
  router.get(
    {
      path: `${API_BASE}/searches/{id}/ltr`,
      validate: { params: schema.object({ id: schema.string() }) },
    },
    async (context, request, response) => {
      const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
      try {
        const ix = await readIndices(os);
        const found = await searchHits<QueryDoc>(os, ix.queries, {
          size: 1,
          query: { term: { query_id: request.params.id } },
        });
        const doc = found.hits[0]?._source;
        if (!doc) return response.notFound({ body: { message: `no search ${request.params.id}` } });
        const out = await explainLtr(os, ix, doc);
        return response.ok({ body: out });
      } catch (e) {
        return response.customError({ statusCode: statusOf(e), body: { message: messageOf(e) } });
      }
    }
  );

  // the action names of events tied to a search: the options of the list's event filter
  router.get(
    {
      path: `${API_BASE}/events/actions`,
      validate: { query: schema.object({ linked: schema.boolean({ defaultValue: true }) }) },
    },
    async (context, request, response) => {
      const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
      try {
        const { body }: { body: { aggregations: { a: { buckets: Array<{ key: string }> } } } } =
          await os.search({
            index: (await readIndices(os)).events,
            body: {
              size: 0,
              // for the search list only actions tied to a search: others can never match
              query: request.query.linked ? { exists: { field: 'query_id' } } : { match_all: {} },
              aggs: { a: { terms: { field: 'action_name', size: 200 } } },
            },
          });
        return response.ok({ body: body.aggregations.a.buckets.map((b) => b.key).sort() });
      } catch (e) {
        return response.customError({ statusCode: statusOf(e), body: { message: messageOf(e) } });
      }
    }
  );

  router.get(
    {
      path: `${API_BASE}/sessions`,
      validate: {
        query: schema.object({
          from: schema.string({ defaultValue: 'now-30d' }),
          to: schema.string({ defaultValue: 'now' }),
          min_searches: schema.number({ defaultValue: 0, min: 0, max: 1000 }),
          event: eventSchema,
          sort: schema.oneOf(
            [schema.literal('start'), schema.literal('duration_ms'), schema.literal('searches')],
            { defaultValue: 'start' }
          ),
          direction: schema.oneOf([schema.literal('asc'), schema.literal('desc')], {
            defaultValue: 'desc',
          }),
          page: schema.number({ defaultValue: 0, min: 0 }),
          size: schema.number({ defaultValue: 50, min: 1, max: 500 }),
        }),
      },
    },
    async (context, request, response) => {
      const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
      try {
        const { page, size, sort, direction, ...f } = request.query;
        const { sessions, truncated } = await listSessions(os, await readIndices(os), f);
        const key = (s: SessionRow) => (sort === 'start' ? Date.parse(s.start) : s[sort]);
        sessions.sort((a, b) => (direction === 'asc' ? 1 : -1) * (key(a) - key(b)));
        const durations = sessions.map((s) => s.duration_ms);
        const result: SessionListResponse = {
          total: sessions.length,
          truncated,
          min_duration_ms: durations.length ? Math.min(...durations) : null,
          median_duration_ms: median(durations),
          max_duration_ms: durations.length ? Math.max(...durations) : null,
          median_searches: median(sessions.map((s) => s.searches)),
          sessions: sessions.slice(page * size, (page + 1) * size),
        };
        return response.ok({ body: result });
      } catch (e) {
        return response.customError({ statusCode: statusOf(e), body: { message: messageOf(e) } });
      }
    }
  );

  router.get(
    {
      path: `${API_BASE}/sessions/{id}`,
      validate: { params: schema.object({ id: schema.string() }) },
    },
    async (context, request, response) => {
      const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
      try {
        const ix = await readIndices(os);
        const body = {
          size: SESSION_DOCS,
          track_total_hits: true,
          sort: [{ timestamp: 'asc' }],
          query: { term: { session_id: request.params.id } },
        };
        const queries = await searchHits<SessionQueryDoc>(os, ix.queries, body);
        const events = await searchHits<SessionEvent>(os, ix.events, body);
        const result: SessionDetailResponse = {
          session_id: request.params.id,
          truncated: queries.total.value > SESSION_DOCS || events.total.value > SESSION_DOCS,
          ...sessionJourney(
            queries.hits.map((h) => h._source),
            events.hits.map((h) => h._source)
          ),
        };
        return response.ok({ body: result });
      } catch (e) {
        return response.customError({ statusCode: statusOf(e), body: { message: messageOf(e) } });
      }
    }
  );

  // how many queries were searched how often, over a time range: the input for query segments
  router.get(
    {
      path: `${API_BASE}/segments/frequencies`,
      validate: {
        query: schema.object({
          from: schema.string({ defaultValue: 'now-30d' }),
          to: schema.string({ defaultValue: 'now' }),
        }),
      },
    },
    async (context, request, response) => {
      const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
      try {
        const { from, to } = request.query;
        const { counts, approximate } = await queryFrequencies(os, await readIndices(os), from, to);
        const out: FrequencyResponse = { counts, approximate };
        return response.ok({ body: out });
      } catch (e) {
        return response.customError({ statusCode: statusOf(e), body: { message: messageOf(e) } });
      }
    }
  );

  router.get(
    {
      path: `${API_BASE}/searches`,
      validate: {
        query: schema.object({
          q: schema.string({ defaultValue: '' }),
          client: schema.string({ defaultValue: '' }),
          from: schema.string({ defaultValue: 'now-30d' }),
          to: schema.string({ defaultValue: 'now' }),
          segment: segmentSchema,
          event: eventSchema,
          page: schema.number({ defaultValue: 0, min: 0 }),
          size: schema.number({ defaultValue: 50, min: 1, max: 500 }),
        }),
      },
    },
    async (context, request, response) => {
      const { page, size, ...filters } = request.query;
      const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
      try {
        const ix = await readIndices(os);
        const segments = await segmentLookup(os, ix, filters);
        const hits = await searchHits<QueryDoc>(os, ix.queries, {
          from: page * size,
          size,
          track_total_hits: true,
          sort: [{ timestamp: 'desc' }],
          query: segments.query,
        });
        const docs = hits.hits.map((h) => h._source);
        const events = await summarizeEvents(
          os,
          ix,
          docs.map((d) => d.query_id)
        );
        const judgments = await loadJudgments(
          os,
          ix,
          docs.map((d) => d.user_query ?? '')
        );
        const { ndcg_cutoff: cutoff } = await readGeneral(os);
        const searches = docs.map((d) => ({
          ...toRow(d, events.get(d.query_id), relevances(d, judgments), cutoff),
          segment: segments.of(d.user_query ?? ''),
        }));
        const result: SearchListResponse = {
          total: hits.total.value,
          searches,
          page_mrr: meanReciprocalRank(searches),
          page_ndcg: mean(searches.map((x) => x.ndcg)),
        };
        return response.ok({ body: result });
      } catch (e) {
        return response.customError({ statusCode: statusOf(e), body: { message: messageOf(e) } });
      }
    }
  );

  router.get(
    {
      path: `${API_BASE}/searches/{id}`,
      validate: { params: schema.object({ id: schema.string() }) },
    },
    async (context, request, response) => {
      const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
      const { id } = request.params;
      try {
        const ix = await readIndices(os);
        const found = await searchHits<QueryDoc>(os, ix.queries, {
          size: 1,
          query: { term: { query_id: id } },
        });
        const doc: QueryDoc | undefined = found.hits[0]?._source;
        if (!doc) return response.notFound({ body: { message: `no search ${id}` } });
        const eventHits = await searchHits<UbiEvent>(os, ix.events, {
          size: 1000,
          sort: [{ timestamp: 'asc' }],
          query: { term: { query_id: id } },
        });
        const events = eventHits.hits.map((h) => h._source);
        const positions = events
          .filter((e) => e.action_name === 'click')
          .map((e) => Number(e.event_attributes?.position?.ordinal));
        const actions: Record<string, number> = {};
        for (const e of events) actions[e.action_name] = (actions[e.action_name] ?? 0) + 1;
        const judgments = await loadJudgments(os, ix, [doc.user_query ?? '']);
        const rel = relevances(doc, judgments);
        const result: SearchDetailResponse = {
          search: toRow(doc, { positions, actions }, rel, (await readGeneral(os)).ndcg_cutoff),
          query: doc.query ?? '',
          hit_ids: doc.query_response_hit_ids ?? [],
          judgments: judgmentsOf(doc, judgments),
          events,
        };
        return response.ok({ body: result });
      } catch (e) {
        return response.customError({ statusCode: statusOf(e), body: { message: messageOf(e) } });
      }
    }
  );

  const filterSchema = {
    q: schema.string({ defaultValue: '' }),
    client: schema.string({ defaultValue: '' }),
    from: schema.string({ defaultValue: 'now-30d' }),
    to: schema.string({ defaultValue: 'now' }),
    segment: segmentSchema,
    event: eventSchema,
  };

  router.get(
    { path: `${API_BASE}/judge/unjudged`, validate: { query: schema.object(filterSchema) } },
    async (context, request, response) => {
      const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
      try {
        const judge = await readSection<JudgeSettings>(os, 'judge', DEFAULT_JUDGE_SETTINGS);
        if (!judge.enabled) return response.badRequest({ body: { message: 'the judge is off' } });
        const c = await unjudged(os, await readIndices(os), request.query);
        const body: UnjudgedCount = {
          pairs: c.pairs.length,
          queries: new Set(c.pairs.map((p) => p.query)).size,
          searches: c.searches,
          no_document: c.noDocument,
        };
        return response.ok({ body });
      } catch (e) {
        return response.customError({ statusCode: statusOf(e), body: { message: messageOf(e) } });
      }
    }
  );

  router.post(
    {
      path: `${API_BASE}/judge`,
      validate: {
        body: schema.object({
          filters: schema.object(filterSchema),
          limit: schema.number({ min: 1, max: 100 }),
        }),
      },
    },
    async (context, request, response) => {
      const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
      try {
        const judge = await readSection<JudgeSettings>(os, 'judge', DEFAULT_JUDGE_SETTINGS);
        const problems = validateJudgeSettings(judge);
        if (!judge.enabled) problems.unshift('the judge is off');
        if (problems.length) return response.badRequest({ body: { message: problems.join('; ') } });
        const apiKey =
          (await readStoredKeys(os))[judge.provider as KeyedProvider] ??
          process.env[JUDGE_API_KEY_ENV];
        // an OpenAI-compatible server such as Ollama may need no key
        if (!apiKey && judge.provider !== 'openai')
          return response.badRequest({ body: { message: `no API key for ${judge.provider}` } });
        const ix = await readIndices(os);
        problems.push(...validateIndices(ix, true));
        if (problems.length) return response.badRequest({ body: { message: problems.join('; ') } });
        const c = await unjudged(os, ix, request.body.filters);
        const body = await judgePairs(
          os,
          ix,
          judge,
          apiKey,
          c.pairs.slice(0, request.body.limit),
          c.texts
        );
        body.remaining = c.pairs.length - body.judged - body.uncertain;
        return response.ok({ body });
      } catch (e) {
        return response.customError({ statusCode: statusOf(e), body: { message: messageOf(e) } });
      }
    }
  );
}

interface Pair {
  query: string;
  id: string;
}

/** How often each query was searched over a time range: the input for query segments. */
async function queryFrequencies(os: OpenSearchClient, ix: Indices, from: string, to: string) {
  // shortcut: counts the 10000 most searched queries; rarer ones count as tail (approximate
  // is set). Upgrade to a composite aggregation if that matters.
  const { body }: { body: FrequencyAggs } = await os.search({
    index: ix.queries,
    body: {
      size: 0,
      query: { range: { timestamp: { gte: from, lte: to } } },
      aggs: { q: { terms: { field: 'user_query', size: 10000 } } },
    },
  });
  const byQuery = new Map<string, number>();
  for (const b of body.aggregations?.q.buckets ?? []) {
    if (b.key.trim()) byQuery.set(b.key, b.doc_count);
  }
  const byFreq = new Map<number, number>();
  for (const n of byQuery.values()) byFreq.set(n, (byFreq.get(n) ?? 0) + 1);
  return {
    byQuery,
    counts: [...byFreq].map(([freq, queries]): FrequencyCount => ({ freq, queries })),
    approximate: (body.aggregations?.q.sum_other_doc_count ?? 0) > 0,
  };
}

// shortcut: the event filter passes at most this many search ids (OpenSearch's default
// index.max_terms_count); past it the list asks for a shorter time range. Upgrade to a
// denormalized per-search action list on ubi_queries if that limit gets in the way.
const MAX_EVENT_SEARCHES = 65536;

interface QueryIdAggs {
  aggregations: {
    ids: { buckets: Array<{ key: { id: string } }>; after_key?: Record<string, string> };
  };
}

/** query_ids of the searches with an event of this action (events can't precede their search). */
async function queryIdsWithEvent(os: OpenSearchClient, ix: Indices, action: string, from: string) {
  const ids: string[] = [];
  let after: Record<string, string> | undefined;
  do {
    const { body }: { body: QueryIdAggs } = await os.search({
      index: ix.events,
      body: {
        size: 0,
        query: {
          bool: {
            filter: [{ term: { action_name: action } }, { range: { timestamp: { gte: from } } }],
          },
        },
        aggs: {
          ids: {
            composite: {
              size: 10000,
              sources: [{ id: { terms: { field: 'query_id' } } }],
              ...(after ? { after } : {}),
            },
          },
        },
      },
    });
    const { buckets, after_key: next } = body.aggregations.ids;
    for (const b of buckets) ids.push(b.key.id);
    if (ids.length > MAX_EVENT_SEARCHES)
      throw Object.assign(
        new Error(
          `more than ${MAX_EVENT_SEARCHES} searches have a ${action} event: shorten the time range`
        ),
        { statusCode: 400 }
      );
    after = buckets.length ? next : undefined;
  } while (after);
  return ids;
}

// shortcut: the session list considers the newest MAX_SESSIONS sessions in the time range;
// narrow the range to reach older ones. A session's detail reads at most SESSION_DOCS searches
// and SESSION_DOCS events.
const MAX_SESSIONS = 5000;
const SESSION_DOCS = 5000;
// sessions whose numbers one request computes: with up to 50 action buckets each, it stays under
// OpenSearch's default search.max_buckets (65535)
const SESSION_BATCH = 1000;

interface SessionPickAggs {
  aggregations?: { s: { sum_other_doc_count: number; buckets: Array<{ key: string }> } };
}

interface SessionAggs {
  aggregations?: {
    s: {
      buckets: Array<{
        key: string;
        first: { value_as_string: string };
        last: { value_as_string: string };
        searches: { doc_count: number };
        actions: { buckets: Array<{ key: string; doc_count: number }> };
      }>;
    };
  };
}

interface SessionIdAggs {
  aggregations: {
    ids: {
      buckets: Array<{ key: { id: string }; doc_count: number }>;
      after_key?: Record<string, string>;
    };
  };
}

/** session_ids with at least `min` docs matching `query` in the index; exact, by paging. */
async function sessionsWith(os: OpenSearchClient, index: string, query: object, min: number) {
  const ids: string[] = [];
  let after: Record<string, string> | undefined;
  do {
    const { body }: { body: SessionIdAggs } = await os.search({
      index,
      body: {
        size: 0,
        query,
        aggs: {
          ids: {
            composite: {
              size: 10000,
              sources: [{ id: { terms: { field: 'session_id' } } }],
              ...(after ? { after } : {}),
            },
          },
        },
      },
    });
    const { buckets, after_key: next } = body.aggregations.ids;
    for (const b of buckets) if (b.doc_count >= min) ids.push(b.key.id);
    if (ids.length > MAX_EVENT_SEARCHES)
      throw Object.assign(
        new Error(`more than ${MAX_EVENT_SEARCHES} sessions match: shorten the time range`),
        { statusCode: 400 }
      );
    after = buckets.length ? next : undefined;
  } while (after);
  return ids;
}

/** Sessions with activity in the time range, newest first, from queries and events together. */
async function listSessions(
  os: OpenSearchClient,
  ix: Indices,
  f: { from: string; to: string; min_searches: number; event: string }
) {
  const inRange = { range: { timestamp: { gte: f.from, lte: f.to } } };
  // filters pick their sessions over the whole range first, so the newest-sessions cap below
  // only limits how many matching sessions are listed, not which ones are found
  const filter: object[] = [inRange];
  for (const ids of [
    f.min_searches > 0 ? await sessionsWith(os, ix.queries, inRange, f.min_searches) : null,
    f.event
      ? await sessionsWith(
          os,
          ix.events,
          { bool: { filter: [inRange, { term: { action_name: f.event } }] } },
          1
        )
      : null,
  ])
    if (ids) filter.push({ terms: { session_id: ids } });
  // pass 1 picks the newest sessions; their numbers come from pass 2, because a terms
  // aggregation's per-shard candidates can miss part of a session's docs
  const index = `${ix.queries},${ix.events}`;
  const { body: picked }: { body: SessionPickAggs } = await os.search({
    index,
    body: {
      size: 0,
      query: { bool: { filter } },
      aggs: {
        s: {
          terms: { field: 'session_id', size: MAX_SESSIONS, order: { last: 'desc' } },
          aggs: { last: { max: { field: 'timestamp' } } },
        },
      },
    },
  });
  const ids = (picked.aggregations?.s.buckets ?? []).map((b) => b.key);
  const sessions: SessionRow[] = [];
  for (let i = 0; i < ids.length; i += SESSION_BATCH) {
    const batch = ids.slice(i, i + SESSION_BATCH);
    const { body }: { body: SessionAggs } = await os.search({
      index,
      body: {
        size: 0,
        query: { bool: { filter: [inRange, { terms: { session_id: batch } }] } },
        aggs: {
          s: {
            // every shard returns every listed session: the numbers are exact
            terms: { field: 'session_id', size: batch.length, shard_size: batch.length },
            aggs: {
              first: { min: { field: 'timestamp' } },
              last: { max: { field: 'timestamp' } },
              // query docs have no action_name: searches count from the queries index, so
              // installations that log no "search" event still get them
              searches: { filter: { bool: { must_not: { exists: { field: 'action_name' } } } } },
              actions: { terms: { field: 'action_name', size: 50 } },
            },
          },
        },
      },
    });
    for (const b of body.aggregations?.s.buckets ?? [])
      sessions.push({
        session_id: b.key,
        start: b.first.value_as_string,
        end: b.last.value_as_string,
        duration_ms: Date.parse(b.last.value_as_string) - Date.parse(b.first.value_as_string),
        searches: b.searches.doc_count,
        actions: Object.fromEntries(b.actions.buckets.map((a) => [a.key, a.doc_count])),
      });
  }
  return { sessions, truncated: (picked.aggregations?.s.sum_other_doc_count ?? 0) > 0 };
}

/** The segment of each query over the filters' time range, and the query clause for a segment. */
async function segmentLookup(os: OpenSearchClient, ix: Indices, f: SearchFilters) {
  const { byQuery, counts } = await queryFrequencies(os, ix, f.from, f.to);
  const t = segmentThresholds(counts, await readSegments(os));
  const of = (q: string) => segmentOf(byQuery.get(q) ?? 0, t);
  const inSegment = (seg: Segment) => [...byQuery.keys()].filter((q) => of(q) === seg);
  const filter: object[] = searchFilter(f);
  const mustNot: object[] = [];
  // queries outside the counted ones are tail, so tail is "neither head nor torso"
  if (f.segment === 'tail')
    mustNot.push({ terms: { user_query: [...inSegment('head'), ...inSegment('torso')] } });
  else if (f.segment) filter.push({ terms: { user_query: inSegment(f.segment) } });
  if (f.event)
    filter.push({ terms: { query_id: await queryIdsWithEvent(os, ix, f.event, f.from) } });
  return { of, query: { bool: { filter, must_not: mustNot } } };
}

/**
 * Unjudged (query, result) pairs of the searches matching the filters, newest search first,
 * and the text the judge reads for each result. Pairs whose result is not in the documents
 * index are only counted: there is nothing to judge.
 */
async function unjudged(os: OpenSearchClient, ix: Indices, filters: SearchFilters) {
  // shortcut: scans the newest 10000 matching searches; page with search_after for more
  const hits = await searchHits<QueryDoc>(os, ix.queries, {
    size: 10000,
    sort: [{ timestamp: 'desc' }],
    query: (await segmentLookup(os, ix, filters)).query,
    _source: ['user_query', 'query_response_hit_ids'],
  });
  const docs = hits.hits.map((h) => h._source);
  const judgments = await loadJudgments(
    os,
    ix,
    docs.map((d) => d.user_query ?? ''),
    true
  );
  const seen = new Set<string>();
  const candidates: Pair[] = [];
  for (const d of docs) {
    const query = d.user_query ?? '';
    for (const id of d.query_response_hit_ids ?? []) {
      const key = `${query}\u0000${id}`;
      if (id == null || !query || seen.has(key) || judgments.get(query)?.has(id)) continue;
      seen.add(key);
      candidates.push({ query, id });
    }
  }
  const texts = await documentTexts(os, ix, [...new Set(candidates.map((p) => p.id))]);
  const pairs = candidates.filter((p) => texts.has(p.id));
  return { pairs, texts, searches: docs.length, noDocument: candidates.length - pairs.length };
}

/** object id -> "field: value · field: value" from the documents index; missing ids absent. */
async function documentTexts(os: OpenSearchClient, s: Indices, ids: string[]) {
  const out = new Map<string, string>();
  // an empty index name would search every index
  if (!ids.length || !s.docs_index) return out;
  const fields = docsFields(s);
  const byId = s.docs_id_field === '_id';
  try {
    // shortcut: up to 10000 distinct results per scan
    const res: {
      body: { hits: { hits: Array<{ _id: string; _source: Record<string, unknown> }> } };
    } = await os.search({
      index: s.docs_index,
      body: {
        size: Math.min(ids.length, 10000),
        query: byId ? { ids: { values: ids } } : { terms: { [s.docs_id_field]: ids } },
        _source: byId ? fields : [...fields, s.docs_id_field],
      },
    });
    for (const h of res.body.hits.hits) {
      const id = byId ? h._id : String(sourceValue(h._source, s.docs_id_field));
      const parts = fields
        .map((f) => [f, sourceValue(h._source, f)] as const)
        .filter(([, v]) => v != null && v !== '')
        .map(([f, v]) => `${f}: ${[v].flat().join(', ')}`);
      if (parts.length) out.set(id, parts.join(' · '));
    }
  } catch (e) {
    if (statusOf(e) !== 404) throw e; // no such index: every result counts as without document
  }
  return out;
}

const JUDGMENT_FIELDS = {
  user_query: { type: 'keyword' },
  object_id: { type: 'keyword' },
  relevance: { type: 'byte' },
  source: { type: 'keyword' },
  grade: { type: 'byte' },
  scale: { type: 'keyword' },
  provider: { type: 'keyword' },
  model: { type: 'keyword' },
  reason: { type: 'text' },
  confidence: { type: 'float' },
  judged_at: { type: 'date' },
};

/** Creates ubi_judgments, or adds the LLM fields to an existing one. */
async function ensureJudgmentsIndex(os: OpenSearchClient, index: string) {
  const { body: exists }: { body: boolean } = await os.indices.exists({ index });
  if (exists) await os.indices.putMapping({ index, body: { properties: JUDGMENT_FIELDS } });
  else
    await os.indices.create({
      index,
      body: { mappings: { properties: JUDGMENT_FIELDS } },
    });
}

/** Judges the pairs, one call per query, and stores every answer as an llm judgment. */
async function judgePairs(
  os: OpenSearchClient,
  ix: Indices,
  s: JudgeSettings,
  apiKey: string | undefined,
  pairs: Pair[],
  texts: Map<string, string>
): Promise<JudgeRunResult> {
  const result: JudgeRunResult = {
    judged: 0,
    uncertain: 0,
    failed: 0,
    remaining: 0,
    errors: [],
    items: [],
  };
  const byQuery = new Map<string, string[]>();
  for (const p of pairs) byQuery.set(p.query, [...(byQuery.get(p.query) ?? []), p.id]);
  await ensureJudgmentsIndex(os, ix.judgments);
  for (const [query, ids] of byQuery) {
    let graded: Graded[];
    try {
      graded = await judgeResults(
        s,
        apiKey,
        query,
        ids.map((id) => texts.get(id) ?? '')
      );
    } catch (e) {
      result.failed += ids.length;
      if (result.errors.length < 5) result.errors.push(`"${query}": ${messageOf(e)}`);
      continue;
    }
    const judgedAt = new Date().toISOString();
    const body = ids.flatMap((id, i) => {
      const g = graded[i];
      const doc = {
        user_query: query,
        object_id: id,
        source: 'llm',
        relevance: g.grade == null ? null : toRelevance(g.grade, s.scale),
        grade: g.grade,
        scale: s.scale,
        provider: s.provider,
        model: s.model,
        reason: g.reason,
        confidence: g.confidence,
        judged_at: judgedAt,
      };
      // one doc per (query, result), so judging again replaces it
      const _id = 'llm-' + createHash('sha1').update(`${query}\u0000${id}`).digest('hex');
      return [{ index: { _index: ix.judgments, _id } }, doc];
    });
    const { body: written }: { body: { errors: boolean } } = await os.bulk({
      body,
      refresh: 'wait_for',
    });
    if (written.errors) {
      result.failed += ids.length;
      if (result.errors.length < 5) result.errors.push(`"${query}": storing the judgments failed`);
      continue;
    }
    ids.forEach((id, i) =>
      result.items.push({
        query,
        document: texts.get(id) ?? id,
        grade: graded[i].grade,
        label: gradeLabel(s.scale, graded[i].grade),
        reason: graded[i].reason ?? '',
      })
    );
    const uncertain = graded.filter((g) => g.grade == null).length;
    result.uncertain += uncertain;
    result.judged += ids.length - uncertain;
  }
  return result;
}

/**
 * Re-runs a search's LTR rescore on the documents it showed, logging each feature, and splits
 * each score by feature when the model is linear. The scores are today's, not the user's.
 */
async function explainLtr(
  os: OpenSearchClient,
  ix: Indices,
  doc: QueryDoc
): Promise<LtrExplanationResponse> {
  const found = ltrRescoreOf(doc.query ?? '');
  if (!found) return { ltr: null };
  // UBI doesn't store the index searched: the replay needs the configured catalog
  if (!ix.docs_index) return { ltr: null, needs_docs_index: found.model };
  const { body: stored } = await os.transport.request({
    method: 'GET',
    path: `/_ltr/_model/${encodeURIComponent(found.model)}`,
  });
  const m = (stored as { _source: LtrStoreModel })._source.model;
  const splitter = ltrSplitter(
    m.model.type,
    m.model.definition,
    m.model.feature_normalizers,
    m.feature_set.features.map((f) => f.name)
  );
  const inner = (found.rescore.query ?? {}) as Record<string, unknown>;

  const ids = (doc.query_response_hit_ids ?? []).filter((x): x is string => x != null);
  const byId = ix.docs_id_field === '_id';
  const res: {
    body: {
      hits: {
        hits: Array<{
          _id: string;
          _score: number;
          _source: Record<string, unknown>;
          fields?: { _ltrlog?: Array<{ f: Array<{ name: string; value?: number }> }> };
        }>;
      };
    };
  } = ids.length
    ? await os.search({
        index: ix.docs_index,
        body: {
          size: ids.length,
          query: byId ? { ids: { values: ids } } : { terms: { [ix.docs_id_field]: ids } },
          _source: byId ? false : [ix.docs_id_field],
          // the model's score alone, whatever weights the search gave the two stages
          rescore: {
            window_size: ids.length,
            query: { ...inner, query_weight: 0, rescore_query_weight: 1 },
          },
          ext: { ltr_log: { log_specs: { name: 'f', rescore_index: 0 } } },
        },
      })
    : { body: { hits: { hits: [] } } };

  const texts = await documentTexts(os, ix, ids);
  const scored = new Map(
    res.body.hits.hits.map((h) => [
      byId ? h._id : String(sourceValue(h._source, ix.docs_id_field)),
      h,
    ])
  );
  const hits = (doc.query_response_hit_ids ?? []).map((id, i) => {
    const h = id == null ? undefined : scored.get(id);
    const logged = (h?.fields?._ltrlog?.[0]?.f ?? []).map((f) => ({
      name: f.name,
      value: f.value ?? null,
    }));
    const features: LtrFeature[] =
      h && splitter.method
        ? splitter.split(logged, h._score)
        : logged.map((f) => ({ ...f, contribution: null }));
    const text = (id != null && texts.get(id)) || '';
    return { rank: i + 1, id: id ?? '—', text, score: h?._score ?? null, features };
  });
  return {
    ltr: {
      model: found.model,
      type: m.model.type,
      feature_set: m.feature_set.name,
      params: found.params,
      split: splitter.method !== null,
      method: splitter.method,
      base: splitter.method ? splitter.base : 0,
      unsplit_reason: splitter.method ? null : splitter.reason,
      mixed: Number(inner.query_weight ?? 1) !== 0,
      hits,
    },
  };
}
