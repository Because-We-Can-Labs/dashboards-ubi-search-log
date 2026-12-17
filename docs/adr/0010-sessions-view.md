# 10. A sessions view next to the search list

Date: 2026-12-17
Status: Accepted

## Context

The search list judges one search at a time. Whether a shopper got anywhere depends on the
session: how many searches, what each added, and whether a purchased product had been returned
by a search. UBI already carries `session_id` on queries and events. Events like carts and
purchases often have no `query_id` (none in the Coveo SIGIR eCom 2021 dataset, for example), so the search list never
shows them, but they do have a `session_id`.

## Decision

A **Sessions** tab lists sessions newest first, over the queries and events indices together.
A first terms aggregation on `session_id` picks the newest sessions. A second one, restricted to
those ids and run in batches of 1000 so it stays under `search.max_buckets`, computes their
numbers. Every shard returns every listed session, so the numbers are exact; one aggregation would
build them from each shard's top candidates and could miss part of a session. Searches are the docs without `action_name`, i.e. the
query docs, so installations that log no `search` event still count them.

Filters ("N+ searches", "has event X") first collect their session ids over the whole time range
with paged composite aggregations, then restrict the list. The list itself holds the newest 5000
matching sessions (under `search.max_buckets`); past that it says so and asks for a shorter range.
A filter matching more than 65536 sessions (`index.max_terms_count`) is refused the same way.

A session's panel reads up to 5000 searches and 5000 events and shows the session's totals
(searches, distinct products returned, purchases, purchases that an earlier search of the session
had returned) and one timeline merging searches and events, minus an event that only mirrors a
stored search. Each search in it links to its own panel. `sessionJourney` (common) computes these;
a search at the same millisecond as a purchase counts as neither before nor after it.

## Consequences

- A session is a window of activity, not one shopping task; the panel says so, and says that a
  search that returned a purchased product did not necessarily cause the purchase.
- Without `session_id` in the data the tab is empty, with a note that the field is optional.
