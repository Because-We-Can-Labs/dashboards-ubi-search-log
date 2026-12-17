# 3. Store settings and API keys in an OpenSearch index

Date: 2026-12-08
Status: Accepted

## Context

The plugin needs editable settings (time range, page size, nDCG cutoff, index names, query
segment shares, judge provider and prompt) and an API key per judge provider. Dashboards'
own advanced settings are per tenant and untyped; `opensearch_dashboards.yml` needs a restart
and file access.

## Decision

Settings live in the `ubi_search_log_settings` index, one document per section: `general`,
`indices`, `segments`, `judge`, `api_keys`. Reads keep only the fields a section's defaults know,
so a field removed in a later version does not block saving.

API keys are entered in the settings dialogue and stored per provider in `api_keys`. They are
**write-only**: no response carries a key, only whether one is stored. A provider without a
stored key falls back to the `UBI_JUDGE_API_KEY` environment variable. Keys never appear in
logs or error messages.

## Consequences

- Settings are shared by every user of the Dashboards instance and survive restarts.
- Keys are **not encrypted**. Anyone who can read `ubi_search_log_settings` can read them, so
  that index's read access must be restricted.
- `UBI_JUDGE_API_KEY` is sent to whichever provider and base URL is selected.
