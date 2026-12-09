# UBI Search Log

An OpenSearch Dashboards plugin that lists searches recorded by
[User Behavior Insights](https://github.com/opensearch-project/user-behavior-insights)
(`ubi_queries`, `ubi_events`), one row per search, with click metrics:

- results, clicks, top and lowest click rank, RR, MRR for the page
- nDCG@k against click-based judgments in the `ubi_judgments` index; k (default 10) is set in Settings → General
- a detail panel per search: results in the order shown, their relevance, clicks,
  carts and purchases, all events, and the query sent to OpenSearch

nDCG needs `ubi_judgments` (`user_query`, `object_id`, `relevance` 0-3). Without that
index the nDCG columns stay blank.

## Install

Every release on the releases page carries one zip per Dashboards version. Install it straight
from the release URL:

```sh
bin/opensearch-dashboards-plugin install \
  https://github.com/It-Depends-Lab/dashboards-ubi-search-log/releases/download/v<version>/ubiSearchLog-<version>-osd-<dashboards-version>.zip
```

or download it and use `file:///path/to/ubiSearchLog-<version>-osd-<dashboards-version>.zip`. The file name is only a label:
the installer reads the versions from the manifest inside the zip.

A plugin only loads on the exact Dashboards version it was built for.

## Build

The plugin builds inside an OpenSearch Dashboards source checkout of the target version:

```sh
git clone --depth 1 --branch 3.10.0 https://github.com/opensearch-project/OpenSearch-Dashboards ~/work/osd/OpenSearch-Dashboards-3.10.0
cd ~/work/osd/OpenSearch-Dashboards-3.10.0 && nvm install && yarn osd bootstrap
./build.sh        # tests, type-check, lint (0 warnings), build/ubiSearchLog-<version>-osd-3.10.0.zip
```

`OSD_VERSION` and `OSD_DIR` override the version and checkout path.

## CI

`.github/workflows/build.yml` builds on every push and pull request and uploads the zip as an
artifact. Pushing a semver tag (`v1.2.3` or `1.2.3`) stamps that version into the plugin, creates the
GitHub release and attaches the zips; a tag with a `-` suffix (`v1.3.0-rc.1`) becomes a prerelease. To support another
Dashboards version, add it to the workflow's `osd_version` matrix.

## API

`/api/ubi_search_log/searches`, `/api/ubi_search_log/searches/{id}` and `/api/ubi_search_log/settings`;
request and response fields are snake_case, as OpenSearch Dashboards conventions ask.

## LLM judge

"Judge unjudged results" (enabled when the judge is on in Settings → LLM-as-judge) grades the
(query, result) pairs of the searches matching the list's filters that have no judgment yet:
"Judge 10", or "Judge all" in batches of 10 with Cancel. The judge reads each result's text from
the documents index set in Settings → Indices; results not found there are skipped and counted.

Providers: Anthropic (official SDK, structured output), OpenAI or a compatible API such as
Ollama (`/chat/completions` with a strict JSON schema), and TypeSafe Jev (`/v1/systemone`, one
choice question per result; grades below the confidence threshold stay unjudged). An answer
that is not exactly one valid grade per result is discarded.

Judgments go to `ubi_judgments` with `source: llm`, the grade on its own scale, the scale, the
model and the reason. nDCG maps every scale onto 0–3, and a click judgment for the same result
wins. `compute_judgments.py` replaces only the click judgments.

## Settings and API keys

Settings live in the `ubi_search_log_settings` index: one document each for `general`,
`indices`, `segments`, `judge` and `api_keys`.

- Indices: the UBI queries, events and judgments indices (defaults `ubi_queries`, `ubi_events`,
  `ubi_judgments`; queries and events may be patterns), and the documents index the judge reads
  result text from, with its id field and text fields.
- Query segments: head / torso / tail. Queries are ranked by how often they were
  searched; head covers the first 33% of all searches, torso the next 34%, tail the rest, and queries
  searched equally often share a segment. The tab previews the split for the list's time range.
 A judge API key is entered in Settings → LLM-as-judge and stored per provider
(`PUT`/`DELETE /api/ubi_search_log/api_keys/{provider}`). It is write-only: no response ever
contains it, only whether one is stored. It is **not encrypted**, so restrict read access to that
index. A provider without a stored key falls back to the `UBI_JUDGE_API_KEY` environment variable
of Dashboards.

## Decisions

Why things are the way they are: [docs/adr](docs/adr/README.md).

## License

Apache-2.0, see [LICENSE](LICENSE) and [NOTICE](NOTICE).
