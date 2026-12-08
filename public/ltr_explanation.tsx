/*
 * Copyright dashboards-ubi-search-log contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useState } from 'react';
import { EuiBasicTableColumn, EuiCallOut, EuiCode, EuiSpacer, EuiText } from '@elastic/eui';
import { HttpStart } from '../../../src/core/public';
import { API_BASE, LtrExplanation, LtrExplanationResponse, LtrHit } from '../common';
import { httpErrorMessage } from './http_error';

const num = (x: number) => (Math.abs(x) >= 100 ? x.toFixed(1) : x.toFixed(3));
const signed = (x: number) => (x >= 0 ? '+' : '−') + num(Math.abs(x));

// a contribution as its number over a bar sized against the hit's largest one
function Part({
  contribution,
  value,
  max,
}: {
  contribution: number;
  value: number | null;
  max: number;
}) {
  const width = max > 0 ? Math.round((Math.abs(contribution) / max) * 100) : 0;
  return (
    <div style={{ minWidth: 70 }}>
      <EuiText
        size="xs"
        color={contribution < 0 ? 'danger' : contribution > 0 ? 'default' : 'subdued'}
      >
        {signed(contribution)}
      </EuiText>
      <EuiText size="xs" color="subdued">
        {value === null ? 'no match' : `value ${num(value)}`}
      </EuiText>
      <div
        aria-hidden
        style={{
          height: 4,
          width: `${width}%`,
          background: contribution < 0 ? '#BD271E' : '#6092C0',
          borderRadius: 2,
        }}
      />
    </div>
  );
}

/** Model score and per-feature columns for the results table, matched to its rows by rank. */
export function ltrColumns<T extends { rank: number }>(
  ltr: LtrExplanation
): Array<EuiBasicTableColumn<T>> {
  const featureNames = ltr.hits.find((h) => h.features.length)?.features.map((f) => f.name) ?? [];
  const hit = (r: T): LtrHit | undefined => ltr.hits[r.rank - 1];
  return [
    {
      name: 'Model score',
      width: '90px',
      render: (r: T) => {
        const s = hit(r)?.score;
        return s == null ? 'not found' : num(s);
      },
    },
    ...featureNames.map((name, i) => ({
      name,
      render: (r: T) => {
        const h = hit(r);
        const f = h?.features[i];
        if (!h || !f) return '—';
        if (f.contribution === null) return f.value === null ? 'no match' : num(f.value);
        const max = Math.max(...h.features.map((x) => Math.abs(x.contribution ?? 0)));
        return <Part contribution={f.contribution} value={f.value} max={max} />;
      },
    })),
  ];
}

/** The LTR explanation of a search; ltr stays null for a search no LTR model reranked. */
export function useLtr(http: HttpStart, queryId: string) {
  const [ltr, setLtr] = useState<LtrExplanation | null>(null);
  const [needsDocsIndex, setNeedsDocsIndex] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setLtr(null);
    setNeedsDocsIndex(null);
    setError(null);
    http
      .get<LtrExplanationResponse>(`${API_BASE}/searches/${encodeURIComponent(queryId)}/ltr`)
      .then((r) => {
        setLtr(r.ltr);
        setNeedsDocsIndex(r.needs_docs_index ?? null);
      })
      .catch((e) => setError(httpErrorMessage(e)));
  }, [http, queryId]);
  return { ltr, needsDocsIndex, error };
}

/** What the LTR columns of the results table mean; nothing for a search without LTR. */
export function LtrNote({
  ltr,
  needsDocsIndex,
  error,
}: {
  ltr: LtrExplanation | null;
  needsDocsIndex: string | null;
  error: string | null;
}) {
  if (needsDocsIndex) {
    return (
      <>
        <EuiCallOut
          size="s"
          iconType="iInCircle"
          title={`Reranked by the LTR model ${needsDocsIndex}`}
        >
          <p>
            To see how each feature scored the results, set Settings → Indices → Documents index to
            the index this search ran on.
          </p>
        </EuiCallOut>
        <EuiSpacer size="s" />
      </>
    );
  }
  if (error) {
    return (
      <>
        <EuiCallOut color="danger" size="s" title={`Could not explain the LTR scores: ${error}`} />
        <EuiSpacer size="s" />
      </>
    );
  }
  if (!ltr) return null;
  return (
    <>
      <EuiText size="s">
        <p>
          Reranked by <EuiCode>{ltr.model}</EuiCode> ({ltr.type}, feature set{' '}
          <EuiCode>{ltr.feature_set}</EuiCode>) with <EuiCode>{JSON.stringify(ltr.params)}</EuiCode>
          .{' '}
          {ltr.method === 'linear' &&
            'Each feature adds its weight times its value to the model score: the feature columns show what each one added.'}
          {ltr.method === 'shap' &&
            `Each score starts from the model's average, ${num(ltr.base)}; the feature columns show how far each feature moved it (SHAP values).`}
          {!ltr.split &&
            `The score can't be split by feature for this model (${ltr.unsplit_reason}); the feature columns show each feature's value.`}
        </p>
      </EuiText>
      <EuiText size="xs" color="subdued">
        <p>
          Model scores are recomputed now from the stored request. If the documents changed since
          the search, they can differ from the ones that ordered the results.
        </p>
      </EuiText>
      {ltr.mixed && (
        <>
          <EuiSpacer size="s" />
          <EuiCallOut
            color="warning"
            size="s"
            title="This search added the first-stage score to the model's; only the model's part is shown."
          />
        </>
      )}
      <EuiSpacer size="s" />
    </>
  );
}
