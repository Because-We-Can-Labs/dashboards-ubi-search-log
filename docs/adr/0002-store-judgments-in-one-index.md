# 2. Store query–document judgements in one index, one document per pair and source

Date: 2026-12-08
Status: Accepted

## Context

nDCG needs a relevance grade for each (query, document) pair the search returned. Grades come
from two places:

- **Your own judgements**, written to the index from outside the plugin, for example by human
  raters.
- **An LLM judge**, run from the plugin on pairs that have no judgement yet.

The two need to be read together for every search on a page, and each must be replaceable
without destroying the other: reloading your own judgements must never delete paid LLM grades.

## Decision

Both kinds live in one OpenSearch index, `ubi_judgments` by default (Settings → Indices →
Judgements index, see ADR 8). One document per (`user_query`, `object_id`, `source`):

| Field | Manual | LLM |
|---|---|---|
| `user_query` (keyword) | the query text as UBI stored it | same |
| `object_id` (keyword) | the result id from `query_response_hit_ids` | same |
| `source` (keyword) | `manual` | `llm` |
| `relevance` (byte, 0–3) | yours | the grade mapped to 0–3 (ADR 5) |
| `grade`, `scale` | — | the grade on the scale it was given in |
| `provider`, `model`, `reason`, `confidence`, `judged_at` | — | how it was produced |

- **LLM ids are deterministic**: `llm-` + SHA-1 of `query \0 object_id`. Judging a pair again
  overwrites it instead of adding a duplicate.
- **Manual ids are yours**; whatever loads them may delete and rewrite every document that is
  not `source: llm`, and must never touch `source: llm`. Any other `source`, or none, reads as
  manual.
- **Manual wins**: when a pair has both, nDCG and the search detail use your judgment, because
  you decided it. The LLM grade fills the gaps.
- **Uncertain LLM grades are stored** with `relevance: null` (Jev below the confidence
  threshold, ADR 4). They count as judged for the "unjudged" scan, so they are not paid for again.
- The plugin creates the index if missing, or adds the LLM fields to an existing mapping.

## Consequences

- One `terms` query on `user_query` loads every judgement a page needs.
- Judgements are keyed by query text, not by search: every search of the same query shares them.
  Queries differing in case or spacing are different queries.
- A judgement is not tied to a catalogue version; when a product changes, its old grades stay
  until rejudged.
- Lowering the Jev threshold later does not retry stored uncertain pairs; delete those
  documents to have them judged again.
- Reads are capped at 10000 judgements per request. The judge refuses to run when that cap is
  reached, since it could not tell judged pairs from unjudged ones and would pay for them again.
