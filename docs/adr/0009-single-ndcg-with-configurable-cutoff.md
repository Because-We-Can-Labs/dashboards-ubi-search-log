# 9. One nDCG metric with a configurable cutoff

Date: 2026-12-08
Status: Accepted

## Context

Showing nDCG, nDCG@5 and nDCG@10 side by side crowded the table and invited comparing numbers
that mostly move together.

## Decision

Show one nDCG@k per search and per page, with k set in Settings → General (default 10, 1–100).
Gain is `2^relevance − 1`; unjudged results count as 0. The ideal ranking is the best order of
the results the search actually returned, not of all judged documents. A search with no
positive judgement has no nDCG. A Judged column shows how many results had a grade.

## Consequences

- nDCG measures ordering within what was returned, not recall of relevant documents missing
  from the results.
- Low judgement coverage pulls nDCG towards whatever few results are judged; read it with the
  Judged column.
