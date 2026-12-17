# 4. LLM judge: three providers, strict answers

Date: 2026-12-08
Status: Accepted

## Context

Your own judgements rarely cover every result a search shows. The rest need another grader. Teams
use different model vendors, and some run models locally.

## Decision

The judge supports three providers:

- **Anthropic** through the official SDK, with structured output (a JSON schema) and refusal
  fallback on models that support it. Default model `claude-opus-5-5`.
- **OpenAI or compatible** over `{base_url}/chat/completions` with a strict JSON schema; the base
  URL makes Ollama, vLLM and similar servers work, and a key is optional for them.
- **TypeSafe Jev** (`/v1/systemone`), one choice question per result. A grade whose chosen option
  has a probability below the **confidence threshold** (default 0.0) is stored as uncertain.

One call per query grades all its pending results. Answers are validated strictly: anything
other than exactly one valid grade per result is discarded and counted as failed. The judge
reads each result's text from the documents index (ADR 8), because UBI stores only result ids;
results without a document are skipped and counted. Calls time out after 180 s.

## Consequences

- Grades are comparable across providers only through the shared scale (ADR 5).
- Jev returns no reason, so its judgements have none.
- Defaults have cost: Opus is the most capable and the most expensive Anthropic model.
