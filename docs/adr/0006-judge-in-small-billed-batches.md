# 6. Run the judge in batches of 10, from the search list's filters

Date: 2026-12-08
Status: Accepted

## Context

Every judge call is billed by its provider. A long single request would time out in the
browser, could not be cancelled, and would show nothing until the end.

## Decision

"Judge unjudged results" works on the pairs of the searches matching the list's current
filters (query, user, segment, time range), scanning the newest 10000 searches. Pairs are judged
in requests of at most 10: "Judge 10" sends one, "Judge all" loops with "Cancel after this
batch". Each batch returns the graded rows, shown as query | document | judgement.

The loop stops when a batch has any failure, makes no progress, or nothing remains, so a
failing pair is never paid for repeatedly.

## Consequences

- Cost is visible and bounded per click, and progress appears every batch.
- Filtering to a segment or a query narrows what is spent.
- Searches beyond the newest 10000 in the filters are not scanned.
