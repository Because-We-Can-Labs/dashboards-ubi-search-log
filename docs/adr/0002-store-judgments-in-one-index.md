# 2. Store query–document judgments in one index, one document per pair and source

Date: 2026-12-08
Status: Accepted

## Context

nDCG needs a relevance grade for each (query, document) pair the search returned. Grades come
from two places:

- **Clicks**: `compute_judgments.py` turns UBI impressions and clicks into a grade (COEC,
  clicks over expected clicks, bucketed into 0–3; pairs shown fewer than 5 times stay unjudged).
- **An LLM judge**, run from the plugin on pairs that have no judgment yet.

The two need to be read together for every search on a page, and each must be replaceable
without destroying the other: recomputing click judgments must never delete paid LLM grades.

## Decision

Both kinds live in one OpenSearch index, `ubi_judgments` by default (Settings → Indices →
Judgments index, see ADR 8). One document per (`user_query`, `object_id`, `source`):

| Field | Click | LLM |
|---|---|---|
| `user_query` (keyword) | the query text as UBI stored it | same |
| `object_id` (keyword) | the result id from `query_response_hit_ids` | same |
| `source` (keyword) | `click` | `llm` |
| `relevance` (byte, 0–3) | from COEC | the grade mapped to 0–3 (ADR 5) |
| `impressions`, `clicks`, `coec` | the evidence | — |
| `grade`, `scale` | — | the grade on the scale it was given in |
| `provider`, `model`, `reason`, `confidence`, `judged_at` | — | how it was produced |

- **LLM ids are deterministic**: `llm-` + SHA-1 of `query \0 object_id`. Judging a pair again
  overwrites it instead of adding a duplicate.
- **Click ids are random**; `compute_judgments.py` deletes all `source: click` documents and
  rewrites them. It never touches `source: llm`.
- **Click wins**: when a pair has both, nDCG and the search detail use the click judgment,
  because it reflects what users actually did. The LLM grade fills the gaps.
- **Uncertain LLM grades are stored** with `relevance: null` (Jev below the confidence
  threshold, ADR 4). They count as judged for the "unjudged" scan, so they are not paid for again.
- The plugin creates the index if missing, or adds the LLM fields to an existing mapping.

## Consequences

- One `terms` query on `user_query` loads every judgment a page needs.
- Judgments are keyed by query text, not by search: every search of the same query shares them.
  Queries differing in case or spacing are different queries.
- A judgment is not tied to a catalogue version; when a product changes, its old grades stay
  until rejudged.
- Lowering the Jev threshold later does not retry stored uncertain pairs; delete those
  documents to have them judged again.
- Reads are capped at 10000 judgments per request. The judge refuses to run when that cap is
  reached, since it could not tell judged pairs from unjudged ones and would pay for them again.
