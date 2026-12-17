/*
 * Copyright dashboards-ubi-visualiser contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import Anthropic from '@anthropic-ai/sdk';
import {
  fillPrompt,
  Graded,
  JUDGE_OUTPUT_SCHEMA,
  JUDGE_SCALES,
  JudgeSettings,
  judgePrompt,
  readGrades,
  readJevAnswers,
} from '../common';

const MAX_TOKENS = 16000;
const TIMEOUT_MS = 180_000;
const JEV_URL = 'https://api.typesafe.ai/v1/systemone';
// models that take server-side refusal fallbacks (fallbacks: 'default')
const FALLBACK_MODELS = /^claude-(fable-5|opus-5|sonnet-5-5)/;

/**
 * Grades the results of one query with the configured judge, one Graded per text in order.
 * Throws when the call fails or the answer is not one valid grade per result.
 */
export async function judgeResults(
  s: JudgeSettings,
  apiKey: string | undefined,
  query: string,
  texts: string[]
): Promise<Graded[]> {
  switch (s.provider) {
    case 'anthropic':
      return claude(new Anthropic({ apiKey, timeout: TIMEOUT_MS }), s, query, texts);
    case 'openai':
      return openAi(s, apiKey, query, texts);
    case 'typesafe':
      return jev(s, apiKey, query, texts);
  }
}

async function claude(
  client: Anthropic,
  s: JudgeSettings,
  query: string,
  texts: string[]
): Promise<Graded[]> {
  const params = {
    model: s.model,
    max_tokens: MAX_TOKENS,
    messages: [{ role: 'user' as const, content: judgePrompt(s, query, texts) }],
    output_config: { format: { type: 'json_schema' as const, schema: JUDGE_OUTPUT_SCHEMA } },
  };
  const msg = FALLBACK_MODELS.test(s.model)
    ? await client.beta.messages.create({
        ...params,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
      })
    : await client.messages.create(params);
  if (msg.stop_reason === 'refusal') throw new Error('the model declined to grade these results');
  if (msg.stop_reason === 'max_tokens') throw new Error('the answer was cut off (max_tokens)');
  let text = '';
  for (const block of msg.content) if (block.type === 'text') text += block.text;
  return readGrades(JSON.parse(text), texts.length, s.scale);
}

async function post(url: string, apiKey: string | undefined, body: unknown): Promise<unknown> {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!res.ok) {
    // the provider's own message helps (wrong model, quota); it never contains our key
    const detail = (await res.text()).slice(0, 300);
    throw new Error(`${new URL(url).host} answered ${res.status}: ${detail}`);
  }
  return res.json();
}

async function openAi(
  s: JudgeSettings,
  apiKey: string | undefined,
  query: string,
  texts: string[]
): Promise<Graded[]> {
  const answer = (await post(`${s.base_url.replace(/\/+$/, '')}/chat/completions`, apiKey, {
    model: s.model,
    messages: [{ role: 'user', content: judgePrompt(s, query, texts) }],
    response_format: {
      type: 'json_schema',
      json_schema: { name: 'grades', strict: true, schema: JUDGE_OUTPUT_SCHEMA },
    },
  })) as { choices?: Array<{ message?: { content?: unknown; refusal?: unknown } }> };
  const message = answer.choices?.[0]?.message;
  if (typeof message?.refusal === 'string')
    throw new Error(`the model declined: ${message.refusal}`);
  if (typeof message?.content !== 'string') throw new Error('the answer has no message content');
  return readGrades(JSON.parse(message.content), texts.length, s.scale);
}

/** Jev writes no text: the filled prompt is the state, each result one choice question. */
async function jev(
  s: JudgeSettings,
  apiKey: string | undefined,
  query: string,
  texts: string[]
): Promise<Graded[]> {
  const criteria: Record<string, string> = {};
  for (const g of JUDGE_SCALES[s.scale].grades)
    criteria[String(g.value)] = `${g.label}: ${g.meaning}`;
  const questions: Record<string, unknown> = {};
  texts.forEach((_, i) => {
    questions[`r${i + 1}`] = {
      type: 'choice',
      instructions: `Which grade does result [${i + 1}] get for this query?`,
      criteria,
    };
  });
  const answer = (await post(JEV_URL, apiKey, {
    model: s.model,
    state: fillPrompt(s, query, texts),
    questions,
  })) as { answers?: unknown };
  return readJevAnswers(answer.answers, texts.length, s.scale, s.min_confidence);
}
