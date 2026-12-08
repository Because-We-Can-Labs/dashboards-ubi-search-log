/*
 * Copyright dashboards-ubi-search-log contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useState } from 'react';
import {
  EuiButton,
  EuiButtonEmpty,
  EuiCallOut,
  EuiFieldNumber,
  EuiFieldText,
  EuiForm,
  EuiFormRow,
  EuiIcon,
  EuiLoadingSpinner,
  EuiModal,
  EuiModalBody,
  EuiModalFooter,
  EuiModalHeader,
  EuiModalHeaderTitle,
  EuiSelect,
  EuiSpacer,
  EuiSwitch,
  EuiTabbedContent,
  EuiText,
  EuiTextArea,
} from '@elastic/eui';
import { HttpStart, NotificationsStart } from '../../../src/core/public';
import {
  API_BASE,
  DEFAULT_GENERAL_SETTINGS,
  DEFAULT_JUDGE_PROMPT,
  DEFAULT_JUDGE_SETTINGS,
  GeneralSettings,
  JUDGE_API_KEY_ENV,
  JUDGE_SCALE_IDS,
  JUDGE_SCALES,
  JudgeProvider,
  JudgeScale,
  JudgeSettings,
  PAGE_SIZES,
  Settings,
  SettingsResponse,
  validateGeneralSettings,
  validateJudgeSettings,
} from '../common';
import { httpErrorMessage } from './http_error';

const PROVIDERS: Array<{ value: JudgeProvider; text: string; model: string }> = [
  { value: 'anthropic', text: 'Anthropic API', model: 'claude-sonnet-5-5' },
  { value: 'bedrock', text: 'AWS Bedrock', model: '' }, // a Bedrock model or inference-profile id
  { value: 'openai', text: 'OpenAI-compatible (OpenAI, Ollama, vLLM…)', model: '' },
  // a pinned version keeps the confidence threshold meaningful; jev-latest moves with releases
  { value: 'typesafe', text: 'TypeSafe Jev (decision model)', model: 'jev-1.14.0' },
];

function GeneralTab({
  general,
  set,
}: {
  general: GeneralSettings;
  set: (g: GeneralSettings) => void;
}) {
  const problems = validateGeneralSettings(general);
  return (
    <EuiForm component="form" isInvalid={problems.length > 0} error={problems}>
      <EuiSpacer size="m" />
      <EuiFormRow
        label="Default time range"
        helpText="Where the search list starts when the page opens, as date math: now-24h, now-7d, now-30d…"
      >
        <EuiFieldText
          value={general.default_range}
          onChange={(e) => set({ ...general, default_range: e.target.value })}
        />
      </EuiFormRow>
      <EuiFormRow
        label="Rows per page"
        helpText="How many searches the list shows per page when it opens."
      >
        <EuiSelect
          options={PAGE_SIZES.map((n) => ({ value: n, text: String(n) }))}
          value={general.page_size}
          onChange={(e) => set({ ...general, page_size: Number(e.target.value) })}
        />
      </EuiFormRow>
      <EuiFormRow
        label="nDCG cutoff"
        helpText="nDCG scores only the top this many results of each search (nDCG@k)."
      >
        <EuiFieldNumber
          min={1}
          max={100}
          value={general.ndcg_cutoff}
          onChange={(e) => set({ ...general, ndcg_cutoff: e.target.valueAsNumber })}
        />
      </EuiFormRow>
    </EuiForm>
  );
}

function JudgeTab({
  judge,
  set,
  keySet,
}: {
  judge: JudgeSettings;
  set: (j: JudgeSettings) => void;
  keySet: boolean;
}) {
  const problems = validateJudgeSettings(judge);
  const field = <K extends keyof JudgeSettings>(key: K, value: JudgeSettings[K]) =>
    set({ ...judge, [key]: value });
  return (
    <EuiForm component="form" isInvalid={problems.length > 0} error={problems}>
      <EuiSpacer size="m" />
      <EuiText size="s" color="subdued">
        <p>
          A model grades each result of a search for its query, on the scale chosen below. Running
          the judge is not built yet.
        </p>
      </EuiText>
      <EuiSpacer size="m" />
      <EuiFormRow>
        <EuiSwitch
          label="Enable the LLM judge"
          checked={judge.enabled}
          onChange={(e) => field('enabled', e.target.checked)}
        />
      </EuiFormRow>
      <EuiFormRow label="Provider">
        <EuiSelect
          options={PROVIDERS.map(({ value, text }) => ({ value, text }))}
          value={judge.provider}
          onChange={(e) => {
            const provider = e.target.value as JudgeProvider;
            // model ids differ per provider, so switching resets it to that provider's default
            set({
              ...judge,
              provider,
              model: PROVIDERS.find((p) => p.value === provider)?.model ?? '',
            });
          }}
        />
      </EuiFormRow>
      <EuiFormRow label="Model" helpText="The provider's model id.">
        <EuiFieldText value={judge.model} onChange={(e) => field('model', e.target.value)} />
      </EuiFormRow>
      {judge.provider === 'openai' && (
        <EuiFormRow
          label="Base URL"
          helpText="e.g. https://api.openai.com/v1 or http://ollama:11434/v1"
        >
          <EuiFieldText
            value={judge.base_url}
            onChange={(e) => field('base_url', e.target.value)}
          />
        </EuiFormRow>
      )}
      {judge.provider === 'typesafe' && (
        <EuiFormRow
          label="Confidence threshold"
          helpText={
            'Jev returns a probability for each grade. A result whose chosen grade is less ' +
            'likely than this stays unjudged instead of getting an uncertain grade. 0 keeps every grade.'
          }
        >
          <EuiFieldNumber
            min={0}
            max={1}
            step={0.01}
            value={judge.min_confidence}
            onChange={(e) => field('min_confidence', e.target.valueAsNumber)}
          />
        </EuiFormRow>
      )}
      {judge.provider === 'bedrock' && (
        <EuiFormRow label="AWS region">
          <EuiFieldText value={judge.region} onChange={(e) => field('region', e.target.value)} />
        </EuiFormRow>
      )}
      <EuiFormRow label="Credentials">
        {judge.provider === 'bedrock' ? (
          <EuiText size="s">
            <p>Uses the AWS credential chain of the Dashboards server (env vars or an IAM role).</p>
          </EuiText>
        ) : (
          <EuiCallOut
            size="s"
            color={keySet ? 'success' : 'warning'}
            iconType={keySet ? 'check' : 'alert'}
            title={keySet ? 'API key is configured' : 'No API key configured'}
          >
            <p>
              The key is never entered here or stored in OpenSearch. Set{' '}
              <code>{JUDGE_API_KEY_ENV}</code> in the Dashboards environment (docker-compose) and
              restart Dashboards.
            </p>
          </EuiCallOut>
        )}
      </EuiFormRow>
      <EuiFormRow
        label="Grading scale"
        helpText={
          <>
            {JUDGE_SCALES[judge.scale].grades.map((g) => (
              <div key={g.value}>
                <strong>
                  {g.value} {g.label}
                </strong>
                : {g.meaning}
              </div>
            ))}
          </>
        }
      >
        <EuiSelect
          options={JUDGE_SCALE_IDS.map((id) => ({ value: id, text: JUDGE_SCALES[id].name }))}
          value={judge.scale}
          onChange={(e) => field('scale', e.target.value as JudgeScale)}
        />
      </EuiFormRow>
      <EuiFormRow
        label={judge.provider === 'typesafe' ? 'Instructions' : 'Prompt'}
        helpText={
          judge.provider === 'typesafe'
            ? 'Jev writes no text: it gets this as the question and picks one grade of the scale per result. {query}, {results} and {scale} are filled in for each search.'
            : '{query}, {results} and {scale} (the grades above) are filled in for each search.'
        }
        fullWidth
        labelAppend={
          <EuiButtonEmpty size="xs" onClick={() => field('prompt', DEFAULT_JUDGE_PROMPT)}>
            Reset to default
          </EuiButtonEmpty>
        }
      >
        <EuiTextArea
          fullWidth
          rows={14}
          value={judge.prompt}
          onChange={(e) => field('prompt', e.target.value)}
          style={{ fontFamily: 'monospace', fontSize: 12 }}
        />
      </EuiFormRow>
    </EuiForm>
  );
}

// a tab whose fields are invalid is marked, since its errors are hidden while another tab is open
const tabName = (label: string, problems: string[]) =>
  problems.length ? (
    <>
      {label} <EuiIcon type="alert" color="danger" size="s" aria-label="has errors" />
    </>
  ) : (
    label
  );

interface Props {
  http: HttpStart;
  notifications: NotificationsStart;
  onClose: () => void;
  onSaved: (settings: Settings) => void;
}

export function SettingsModal({ http, notifications, onClose, onSaved }: Props) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [keySet, setKeySet] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    http
      .get<SettingsResponse>(`${API_BASE}/settings`)
      .then(({ general, judge, api_key_configured: apiKeyConfigured }) => {
        setSettings({ general, judge });
        setKeySet(apiKeyConfigured);
      })
      .catch((e) => setError(httpErrorMessage(e)));
  }, [http]);

  const invalid = settings
    ? validateGeneralSettings(settings.general).length +
        validateJudgeSettings(settings.judge).length >
      0
    : true;

  const save = async () => {
    if (!settings) return;
    setSaving(true);
    setError(null);
    try {
      await http.put(`${API_BASE}/settings`, { body: JSON.stringify(settings) });
      notifications.toasts.addSuccess('UBI Search Log settings saved');
      onSaved(settings);
      onClose();
    } catch (e) {
      setError(httpErrorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <EuiModal onClose={onClose} style={{ width: 720 }} aria-labelledby="ubiSearchLogSettingsTitle">
      <EuiModalHeader>
        <EuiModalHeaderTitle id="ubiSearchLogSettingsTitle">Settings</EuiModalHeaderTitle>
      </EuiModalHeader>
      <EuiModalBody>
        {error && (
          <>
            <EuiCallOut color="danger" title={error} size="s" />
            <EuiSpacer size="m" />
          </>
        )}
        {!settings ? (
          !error && <EuiLoadingSpinner size="l" />
        ) : (
          <EuiTabbedContent
            tabs={[
              {
                id: 'general',
                name: tabName('General', validateGeneralSettings(settings.general)),
                content: (
                  <GeneralTab
                    general={settings.general}
                    set={(general) => setSettings({ ...settings, general })}
                  />
                ),
              },
              {
                id: 'judge',
                name: tabName('LLM-as-judge', validateJudgeSettings(settings.judge)),
                content: (
                  <JudgeTab
                    judge={settings.judge}
                    set={(judge) => setSettings({ ...settings, judge })}
                    keySet={keySet}
                  />
                ),
              },
            ]}
          />
        )}
      </EuiModalBody>
      <EuiModalFooter>
        <EuiButtonEmpty
          onClick={() =>
            setSettings({ general: DEFAULT_GENERAL_SETTINGS, judge: DEFAULT_JUDGE_SETTINGS })
          }
          disabled={!settings}
        >
          Restore defaults
        </EuiButtonEmpty>
        <EuiButtonEmpty onClick={onClose}>Cancel</EuiButtonEmpty>
        <EuiButton fill onClick={save} isLoading={saving} disabled={invalid}>
          Save
        </EuiButton>
      </EuiModalFooter>
    </EuiModal>
  );
}
