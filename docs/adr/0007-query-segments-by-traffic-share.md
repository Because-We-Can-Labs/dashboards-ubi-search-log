# 7. Query segments by share of searches

Date: 2026-12-08
Status: Accepted

## Context

Search quality matters most where traffic is. Looking at metrics and judging effort per
head, torso and tail needs a definition that adapts to each shop's traffic.

## Decision

Over the list's time range, count how often each query was searched and rank queries by that
count. Head is the most searched queries that together make up the first **head %** of all
searches (default 33), torso the next **torso %** (default 34), tail the rest. Thresholds are
frequency values, so queries searched equally often always share a segment; a segment can be
empty.

The segment comes from the time range only, not from the query or user filter, so a query does
not change segment while typing. The list shows a Segment column and filter, and the judge
popup respects the filter. Settings → Query segments previews the split.

## Consequences

- A query's segment changes with the time range.
- The count covers the 10000 most searched queries; rarer ones are treated as tail.
