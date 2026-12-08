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

Download the zip for your Dashboards version from the releases page, then:

```sh
bin/opensearch-dashboards-plugin install file:///path/to/ubiSearchLog-<version>.zip
```

A plugin only loads on the exact Dashboards version it was built for.

## Build

The plugin builds inside an OpenSearch Dashboards source checkout of the target version:

```sh
git clone --depth 1 --branch 3.10.0 https://github.com/opensearch-project/OpenSearch-Dashboards ~/work/osd/OpenSearch-Dashboards-3.10.0
cd ~/work/osd/OpenSearch-Dashboards-3.10.0 && nvm install && yarn osd bootstrap
./build.sh        # tests, type-check, lint (0 warnings), build/ubiSearchLog-3.10.0.zip
```

`OSD_VERSION` and `OSD_DIR` override the version and checkout path.

## CI

`.github/workflows/build.yml` builds on every push and pull request and uploads the zip as an
artifact. A `v*` tag also attaches the zip to that GitHub release. To support another
Dashboards version, add it to the workflow's `osd_version` matrix.

## API

`/api/ubi_search_log/searches`, `/api/ubi_search_log/searches/{id}` and `/api/ubi_search_log/settings`;
request and response fields are snake_case, as OpenSearch Dashboards conventions ask.

## License

Apache-2.0, see [LICENSE](LICENSE) and [NOTICE](NOTICE).
