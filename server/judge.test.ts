/*
 * Copyright dashboards-ubi-search-log contributors
 * SPDX-License-Identifier: Apache-2.0
 */

// no provider is called for real: fetch and the Claude SDK are stubbed

const mockCreate = jest.fn();
const mockBetaCreate = jest.fn();
jest.mock('@anthropic-ai/sdk', () => {
  class Anthropic {
    messages = { create: mockCreate };
    beta = { messages: { create: mockBetaCreate } };
  }
  return { __esModule: true, default: Anthropic };
});

import { DEFAULT_JUDGE_SETTINGS, JudgeSettings } from '../common';
import { judgeResults } from './judge';

const settings = (s: Partial<JudgeSettings>): JudgeSettings => ({
  ...DEFAULT_JUDGE_SETTINGS,
  enabled: true,
  ...s,
});
const TEXTS = ['title: magnesium', 'title: zinc'];
const GRADES = {
  grades: [
    { result: 1, grade: 3, reason: 'a' },
    { result: 2, grade: 0, reason: 'b' },
  ],
};
const claudeAnswer = (stop = 'end_turn') => ({
  stop_reason: stop,
  content: [{ type: 'text', text: JSON.stringify(GRADES) }],
});

let fetchMock: jest.Mock;
beforeEach(() => {
  mockCreate.mockReset();
  mockBetaCreate.mockReset();
  fetchMock = jest.fn();
  global.fetch = fetchMock as unknown as typeof fetch;
});
const answer = (body: unknown, status = 200) =>
  fetchMock.mockResolvedValue({
    ok: status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  });

describe('judgeResults', () => {
  it('asks Claude for schema-checked JSON, with refusal fallbacks on current models', async () => {
    mockBetaCreate.mockResolvedValue(claudeAnswer());
    const g = await judgeResults(settings({ model: 'claude-opus-5-5' }), 'k', 'magnesium', TEXTS);
    expect(g.map((x) => x.grade)).toEqual([3, 0]);
    const params = mockBetaCreate.mock.calls[0][0];
    expect(params.fallbacks).toBe('default');
    expect(params.output_config.format.type).toBe('json_schema');
    expect(params.messages[0].content).toContain('[2] title: zinc');
  });

  it('goes without fallbacks on older models, and rejects refusals', async () => {
    mockCreate.mockResolvedValue(claudeAnswer());
    await judgeResults(settings({ model: 'claude-haiku-4-5' }), 'k', 'q', TEXTS);
    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(mockBetaCreate).not.toHaveBeenCalled();
    mockCreate.mockResolvedValue(claudeAnswer('refusal'));
    await expect(
      judgeResults(settings({ model: 'claude-haiku-4-5' }), 'k', 'q', TEXTS)
    ).rejects.toThrow('declined');
  });

  it('calls an OpenAI-compatible API with a strict JSON schema', async () => {
    answer({ choices: [{ message: { content: JSON.stringify(GRADES) } }] });
    const s = settings({
      provider: 'openai',
      model: 'llama3',
      base_url: 'http://ollama:11434/v1/',
    });
    expect((await judgeResults(s, 'k', 'q', TEXTS)).map((x) => x.grade)).toEqual([3, 0]);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('http://ollama:11434/v1/chat/completions');
    expect(init.headers.Authorization).toBe('Bearer k');
    expect(JSON.parse(init.body).response_format.json_schema.strict).toBe(true);
  });

  it('reports a provider error without the key', async () => {
    answer({ error: 'model not found' }, 404);
    const s = settings({ provider: 'openai', model: 'x' });
    await expect(judgeResults(s, 'secret-key', 'q', TEXTS)).rejects.toThrow(
      /api\.openai\.com answered 404: .*model not found/
    );
    await expect(judgeResults(s, 'secret-key', 'q', TEXTS)).rejects.not.toThrow(/secret-key/);
  });

  it('asks Jev one choice question per result and applies the threshold', async () => {
    answer({
      answers: {
        r1: { type: 'choice', choice: '3', probabilities: { '3': 0.95 } },
        r2: { type: 'choice', choice: '2', probabilities: { '2': 0.5, '1': 0.5 } },
      },
    });
    const s = settings({ provider: 'typesafe', model: 'jev-1.14.0', min_confidence: 0.6 });
    expect(await judgeResults(s, 'k', 'magnesium', TEXTS)).toEqual([
      { grade: 3, confidence: 0.95 },
      { grade: null, confidence: 0.5 },
    ]);
    const [url, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(init.body);
    expect(url).toBe('https://api.typesafe.ai/v1/systemone');
    expect(Object.keys(body.questions)).toEqual(['r1', 'r2']);
    expect(body.questions.r1.type).toBe('choice');
    expect(Object.keys(body.questions.r1.criteria).sort()).toEqual(['0', '1', '2', '3']);
    expect(body.state).toContain('magnesium');
    expect(body.state).not.toContain('Return JSON'); // Jev gets no answer-format text
  });
});
