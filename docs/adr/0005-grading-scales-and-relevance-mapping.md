# 5. Grading scales and the 0–3 relevance mapping

Date: 2026-12-08
Status: Accepted

## Context

nDCG reads relevance as 0–3. Teams grade with different scales, and prompts work better when the
labels match the shop's own guidelines.

## Decision

The judge offers three scales:

| Scale | Grades |
|---|---|
| Binary | 0 Not relevant, 1 Relevant |
| WANDS | 0 Irrelevant, 1 Partial, 2 Exact |
| ESCI | 0 Irrelevant, 1 Complement, 2 Substitute, 3 Exact |

The grade is stored as given (`grade`, `scale`) and also mapped to 0–3 for nDCG:
`relevance = round(grade × 3 / max grade)`.

## Consequences

- Binary grades become 0 or 3, WANDS 0, 2 or 3: coarser than ESCI, and nDCG reflects that.
- Changing the scale does not rewrite stored judgements; each keeps the scale it was made with.
