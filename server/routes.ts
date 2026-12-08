/*
 * Copyright dashboards-ubi-search-log contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { schema } from '@osd/config-schema';
import { IRouter, OpenSearchClient } from '../../../src/core/server';
import {
  API_BASE,
  clickStats,
  DEFAULT_GENERAL_SETTINGS,
  DEFAULT_JUDGE_SETTINGS,
  GeneralSettings,
  JUDGE_API_KEY_ENV,
  JudgeSettings,
  mean,
  meanReciprocalRank,
  ndcg,
  SearchDetailResponse,
  SearchListResponse,
  SearchRow,
  Settings,
  SettingsResponse,
  UbiEvent,
  validateGeneralSettings,
  validateJudgeSettings,
} from '../common';

const QUERIES = 'ubi_queries';
const EVENTS = 'ubi_events';
const ORDINAL = 'event_attributes.position.ordinal';
const JUDGMENTS = 'ubi_judgments'; // written by compute_judgments.py

// the parts of OpenSearch responses these routes read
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
interface Judgment {
  user_query: string;
  object_id: string;
  relevance: number;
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

/** user_query -> object_id -> relevance 0-3; empty when the index doesn't exist yet. */
async function loadJudgments(client: OpenSearchClient, userQueries: string[]) {
  const out = new Map<string, Map<string, number>>();
  const queries = [...new Set(userQueries)];
  if (!queries.length) return out;
  try {
    const hits = await searchHits<Judgment>(client, JUDGMENTS, {
      size: 10000,
      query: { terms: { user_query: queries } },
      _source: ['user_query', 'object_id', 'relevance'],
    });
    for (const { _source: j } of hits.hits) {
      const forQuery = out.get(j.user_query) ?? new Map<string, number>();
      forQuery.set(j.object_id, j.relevance);
      out.set(j.user_query, forQuery);
    }
  } catch (e) {
    if (statusOf(e) !== 404) throw e;
  }
  return out;
}

function relevances(
  doc: QueryDoc,
  judgments: Map<string, Map<string, number>>
): Array<number | null> {
  const j = judgments.get(doc.user_query ?? '');
  return (doc.query_response_hit_ids ?? []).map(
    (id) => (id != null ? j?.get(id) : undefined) ?? null
  );
}

interface QueryDoc {
  query_id: string;
  user_query?: string;
  client_id?: string;
  application?: string;
  timestamp: string;
  query?: string;
  query_response_hit_ids?: Array<string | null>; // null when object_id_field isn't a _source field
}

interface EventSummary {
  positions: number[];
  actions: Record<string, number>;
}

/** Click positions and action counts per query_id, in one aggregation. */
async function summarizeEvents(client: OpenSearchClient, queryIds: string[]) {
  const out = new Map<string, EventSummary>();
  if (!queryIds.length) return out;
  const { body }: { body: EventAggs } = await client.search({
    index: EVENTS,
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
): SearchRow {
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
async function readSection<T>(client: OpenSearchClient, id: string, defaults: T): Promise<T> {
  try {
    const { body }: { body: { _source: Partial<T> } } = await client.get({
      index: SETTINGS_INDEX,
      id,
    });
    return { ...defaults, ...body._source };
  } catch (e) {
    if (statusOf(e) === 404) return defaults; // nothing saved yet, or no index yet
    throw e;
  }
}

const readGeneral = (client: OpenSearchClient) =>
  readSection<GeneralSettings>(client, 'general', DEFAULT_GENERAL_SETTINGS);

async function readSettings(client: OpenSearchClient): Promise<Settings> {
  return {
    general: await readGeneral(client),
    judge: await readSection<JudgeSettings>(client, 'judge', DEFAULT_JUDGE_SETTINGS),
  };
}

const settingsResponse = (settings: Settings): SettingsResponse => ({
  ...settings,
  api_key_configured: Boolean(process.env[JUDGE_API_KEY_ENV]),
});

export function defineRoutes(router: IRouter) {
  router.get(
    { path: `${API_BASE}/settings`, validate: false },
    async (context, request, response) => {
      try {
        const settings = await readSettings(context.core.opensearch.client.asCurrentUser);
        return response.ok({ body: settingsResponse(settings) });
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
          judge: schema.object({
            enabled: schema.boolean(),
            provider: schema.oneOf([
              schema.literal('anthropic'),
              schema.literal('bedrock'),
              schema.literal('openai'),
              schema.literal('typesafe'),
            ]),
            model: schema.string({ maxLength: 200 }),
            base_url: schema.string({ maxLength: 500 }),
            region: schema.string({ maxLength: 50 }),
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
        ...validateJudgeSettings(settings.judge),
      ];
      if (errors.length) return response.badRequest({ body: { message: errors.join('; ') } });
      try {
        const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
        for (const [id, body] of Object.entries(settings)) {
          await os.index({ index: SETTINGS_INDEX, id, body, refresh: 'wait_for' });
        }
        return response.ok({ body: settingsResponse(settings) });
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
          page: schema.number({ defaultValue: 0, min: 0 }),
          size: schema.number({ defaultValue: 50, min: 1, max: 500 }),
        }),
      },
    },
    async (context, request, response) => {
      const { q, client: clientFilter, from, to, page, size } = request.query;
      const os: OpenSearchClient = context.core.opensearch.client.asCurrentUser;
      const filter: object[] = [{ range: { timestamp: { gte: from, lte: to } } }];
      if (q) filter.push({ prefix: { user_query: { value: q, case_insensitive: true } } });
      if (clientFilter) filter.push({ term: { client_id: clientFilter } });
      try {
        const hits = await searchHits<QueryDoc>(os, QUERIES, {
          from: page * size,
          size,
          track_total_hits: true,
          sort: [{ timestamp: 'desc' }],
          query: { bool: { filter } },
        });
        const docs = hits.hits.map((h) => h._source);
        const events = await summarizeEvents(
          os,
          docs.map((d) => d.query_id)
        );
        const judgments = await loadJudgments(
          os,
          docs.map((d) => d.user_query ?? '')
        );
        const { ndcg_cutoff: cutoff } = await readGeneral(os);
        const searches = docs.map((d) =>
          toRow(d, events.get(d.query_id), relevances(d, judgments), cutoff)
        );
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
        const found = await searchHits<QueryDoc>(os, QUERIES, {
          size: 1,
          query: { term: { query_id: id } },
        });
        const doc: QueryDoc | undefined = found.hits[0]?._source;
        if (!doc) return response.notFound({ body: { message: `no search ${id}` } });
        const eventHits = await searchHits<UbiEvent>(os, EVENTS, {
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
        const rel = relevances(doc, await loadJudgments(os, [doc.user_query ?? '']));
        const result: SearchDetailResponse = {
          search: toRow(doc, { positions, actions }, rel, (await readGeneral(os)).ndcg_cutoff),
          query: doc.query ?? '',
          hit_ids: doc.query_response_hit_ids ?? [],
          relevance: rel,
          events,
        };
        return response.ok({ body: result });
      } catch (e) {
        return response.customError({ statusCode: statusOf(e), body: { message: messageOf(e) } });
      }
    }
  );
}
