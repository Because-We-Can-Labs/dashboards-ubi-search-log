# 8. Configurable index names, including the documents index

Date: 2026-12-08
Status: Accepted

## Context

UBI's queries index name is fixed by the UBI plugin, but events are written wherever the
application or its pipeline sends them, and installations rename or split indices. The judge
also needs the shop's product catalogue, whose name and fields differ per shop.

## Decision

Settings → Indices holds:

- queries (`ubi_queries`) and events (`ubi_events`): read-only, so names, patterns and
  comma-separated lists are allowed;
- judgements (`ubi_judgments`): written to, so one plain index name;
- the documents index, its id field (`_id` for the document id) and the text fields the judge is
  shown. Required only while the judge is on.

## Consequences

- Whatever writes your own judgements must use the same index name; renaming the judgements index
  in the plugin alone separates the two.
- A missing index shows OpenSearch's "no such index" error on the page.
