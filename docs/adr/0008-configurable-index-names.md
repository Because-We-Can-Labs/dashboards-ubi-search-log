# 8. Configurable index names, including the documents index

Date: 2026-12-08
Status: Accepted

## Context

UBI's queries index name is fixed by the UBI plugin, but events are written wherever the
application or its pipeline sends them, and installations rename or split indices. The judge
also needs the shop's product catalogue, whose name and fields differ per shop.

## Decision

Settings → Indices holds:

- the UBI data prefix (default `ubi`). The UBI indices are named after it: queries
  `<prefix>_queries`, events `<prefix>_events` and judgements `<prefix>_judgments`, so the
  defaults are the UBI plugin's own names. (Amended 2026-12-17: the three names were set one by
  one before, and queries and events could be patterns or lists.)
- the documents index, its id field (`_id` for the document id) and the text fields the judge is
  shown. Required only while the judge is on.

## Consequences

- Whatever writes your own judgements must use the same index name; renaming the judgements index
  in the plugin alone separates the two.
- A missing index shows OpenSearch's "no such index" error on the page.
- Indices named otherwise, split or rolled over need an alias with the prefixed name.
