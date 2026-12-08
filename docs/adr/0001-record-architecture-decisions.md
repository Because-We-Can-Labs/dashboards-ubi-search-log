# 1. Record architecture decisions

Date: 2026-12-08
Status: Accepted

## Context

The plugin made several choices that are not obvious from the code: where data lives, how
the LLM judge is called and what it may cost, how queries are grouped. People changing the
plugin later need the reasons, not only the result.

## Decision

Record each significant decision as an Architecture Decision Record in `docs/adr/`, numbered,
with Status, Context, Decision and Consequences. A decision that changes is not edited away:
a new ADR supersedes it and the old one's status says so.

## Consequences

- Reasons survive beyond the commit that made the change.
- An ADR is written in the same change as the decision it records.
