/*
 * Copyright dashboards-ubi-search-log contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import ReactDOM from 'react-dom';
import {
  EuiBadge,
  EuiBasicTable,
  EuiBasicTableColumn,
  EuiButtonIcon,
  EuiCallOut,
  Criteria,
  EuiCodeBlock,
  EuiDescriptionList,
  EuiFieldSearch,
  EuiFlexGroup,
  EuiFlexItem,
  EuiFlyout,
  EuiFlyoutBody,
  EuiFlyoutHeader,
  EuiHealth,
  EuiIcon,
  EuiLink,
  EuiPage,
  EuiPageBody,
  EuiSpacer,
  EuiStat,
  EuiSuperDatePicker,
  EuiText,
  EuiTextColor,
  EuiTitle,
  EuiToolTip,
} from '@elastic/eui';
import {
  AppMountParameters,
  CoreStart,
  HttpStart,
  NotificationsStart,
} from '../../../src/core/public';
import { SettingsModal } from './settings';
import {
  API_BASE,
  DEFAULT_GENERAL_SETTINGS,
  GeneralSettings,
  PAGE_SIZES,
  PLUGIN_NAME,
  SearchDetailResponse,
  SearchListResponse,
  SearchRow,
  SettingsResponse,
  UbiEvent,
} from '../common';
import { httpErrorMessage } from './http_error';

const fmtTime = (ts: string) => new Date(ts).toLocaleString();

type HealthColor = 'success' | 'primary' | 'warning' | 'danger';

/**
 * Quality levels for metrics in [0, 1] such as RR and nDCG. Near 1 the most useful
 * result was at or very near the top; below 0.5 it typically sat lower than rank 2.
 */
const LEVELS: Array<{ min: number; color: HealthColor; name: string }> = [
  { min: 0.9, color: 'success', name: 'Very good' },
  { min: 0.7, color: 'primary', name: 'Good' },
  { min: 0.5, color: 'warning', name: 'Fair' },
  { min: 0, color: 'danger', name: 'Low' },
];

const ABOUT = {
  rr:
    'Reciprocal rank: 1 divided by the rank of the topmost click (rank 1 gives 1.0, rank 4 gives 0.25). ' +
    'Its average over searches is MRR.',
  ndcg:
    'Normalized discounted cumulative gain: the gain of the order shown divided by the gain of the same ' +
    'results in their ideal order. Labels come from ubi_judgments; results without one add no gain.',
  ndcgEmpty:
    'No result of this search has a positive relevance label, so there is nothing to normalize against.',
};

/** Hover text for a value that cannot be computed. */
function Empty({ why }: { why: string }) {
  return (
    <EuiToolTip content={why}>
      <EuiTextColor color="subdued" tabIndex={0}>
        n/a
      </EuiTextColor>
    </EuiToolTip>
  );
}

/** A [0, 1] metric as a colored dot and value; the tooltip names its level and the metric. */
function Metric({
  value,
  about,
  whenEmpty,
}: {
  value: number | null;
  about: string;
  whenEmpty: string;
}) {
  if (value == null) return <Empty why={whenEmpty} />;
  const level = LEVELS.find((l) => value >= l.min) ?? LEVELS[LEVELS.length - 1];
  return (
    <EuiToolTip
      content={
        <>
          <strong>{level.name}</strong> (at least {level.min.toFixed(1)})
          <br />
          {about}
        </>
      }
    >
      <EuiHealth color={level.color} tabIndex={0}>
        {value.toFixed(2)}
      </EuiHealth>
    </EuiToolTip>
  );
}

const rrMetric = (rr: number, clicks: number, topClickRank: number | null) => (
  <Metric
    value={topClickRank != null ? rr : null}
    about={ABOUT.rr}
    whenEmpty={
      clicks ? 'Clicks were recorded without a rank.' : 'Nobody clicked a result of this search.'
    }
  />
);
const ndcgMetric = (v: number | null) => (
  <Metric value={v} about={ABOUT.ndcg} whenEmpty={ABOUT.ndcgEmpty} />
);

/** Column header with its explanation on hover. */
const head = (label: string, help: string) => (
  <EuiToolTip content={help}>
    <span tabIndex={0}>
      {label} <EuiIcon type="questionInCircle" size="s" color="subdued" aria-hidden={true} />
    </span>
  </EuiToolTip>
);

/** Grades 0-3 from clicks against the clicks its ranks predict (COEC), see compute_judgments.py. */
const GRADES: Array<{ color: HealthColor; meaning: string }> = [
  { color: 'danger', meaning: 'never clicked where it was shown' },
  { color: 'warning', meaning: 'clicked less often than its ranks predict' },
  { color: 'primary', meaning: 'clicked about as often as its ranks predict' },
  { color: 'success', meaning: 'clicked clearly more often than its ranks predict' },
];

function Grade({ rel }: { rel: number | null }) {
  if (rel == null) return <Empty why="No label yet: shown for this query fewer than 5 times." />;
  const grade = GRADES[rel];
  return (
    <EuiToolTip content={`Grade ${rel} of 3: ${grade.meaning}.`}>
      <EuiHealth color={grade.color} tabIndex={0}>
        {rel}
      </EuiHealth>
    </EuiToolTip>
  );
}

function ActionBadges({ actions }: { actions: Record<string, number> }) {
  return (
    <>
      {Object.entries(actions)
        .filter(([name]) => name !== 'click')
        .map(([name, n]) => (
          <EuiBadge
            key={name}
            color={name === 'purchase' ? 'accent' : 'primary'}
            title={`${n} ${name} event${n > 1 ? 's' : ''} that came from this search`}
          >
            {name} {n > 1 ? `×${n}` : ''}
          </EuiBadge>
        ))}
    </>
  );
}

function SearchFlyout({
  http,
  queryId,
  cutoff,
  onClose,
}: {
  http: HttpStart;
  queryId: string;
  cutoff: number;
  onClose: () => void;
}) {
  const [data, setData] = useState<SearchDetailResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setData(null);
    http
      .get<SearchDetailResponse>(`${API_BASE}/searches/${encodeURIComponent(queryId)}`)
      .then(setData)
      .catch((e) => setError(httpErrorMessage(e)));
  }, [http, queryId]);

  // results in the order shown, with what happened at each rank
  const results = useMemo(() => {
    if (!data) return [];
    return data.hit_ids.map((id, i) => {
      const evs = data.events.filter((e) => e.event_attributes?.object?.object_id === id);
      const actions: Record<string, number> = {};
      for (const e of evs) actions[e.action_name] = (actions[e.action_name] ?? 0) + 1;
      // UBI stores null ids when object_id_field isn't a _source field (e.g. "_id")
      return {
        rank: i + 1,
        id: id ?? '—',
        rel: data.relevance[i] ?? null,
        name:
          evs.find((e) => e.event_attributes?.object?.name)?.event_attributes?.object?.name ?? '',
        actions,
      };
    });
  }, [data]);

  const s = data?.search;
  return (
    <EuiFlyout onClose={onClose} size="l" ownFocus aria-labelledby="ubiSearchLogFlyoutTitle">
      <EuiFlyoutHeader hasBorder>
        <EuiTitle size="m">
          <h2 id="ubiSearchLogFlyoutTitle">“{s?.user_query ?? '…'}”</h2>
        </EuiTitle>
        <EuiText size="s" color="subdued">
          {queryId}
        </EuiText>
      </EuiFlyoutHeader>
      <EuiFlyoutBody>
        {error && <EuiCallOut color="danger" title={error} />}
        {s && data && (
          <>
            <EuiDescriptionList
              type="column"
              compressed
              listItems={[
                { title: 'Time', description: fmtTime(s.timestamp) },
                { title: 'User', description: s.client_id || '—' },
                { title: 'Application', description: s.application || '—' },
              ]}
            />
            <EuiSpacer />
            <EuiFlexGroup>
              <EuiFlexItem>
                <EuiStat title={s.results} description="Results" titleSize="s" />
              </EuiFlexItem>
              <EuiFlexItem>
                <EuiStat title={s.clicks} description="Clicks" titleSize="s" />
              </EuiFlexItem>
              <EuiFlexItem>
                <EuiStat title={s.top_click_rank ?? '—'} description="Top click" titleSize="s" />
              </EuiFlexItem>
              <EuiFlexItem>
                <EuiStat
                  title={s.lowest_click_rank ?? '—'}
                  description="Lowest click"
                  titleSize="s"
                />
              </EuiFlexItem>
              <EuiFlexItem>
                <EuiStat
                  title={rrMetric(s.rr, s.clicks, s.top_click_rank)}
                  description="Reciprocal rank"
                  titleSize="s"
                />
              </EuiFlexItem>
            </EuiFlexGroup>
            <EuiSpacer size="s" />
            <EuiFlexGroup>
              <EuiFlexItem>
                <EuiStat title={ndcgMetric(s.ndcg)} description={`nDCG@${cutoff}`} titleSize="s" />
              </EuiFlexItem>
              <EuiFlexItem>
                <EuiStat
                  title={`${s.judged} / ${s.results}`}
                  description="Judged results"
                  titleSize="s"
                />
              </EuiFlexItem>
              <EuiFlexItem />
            </EuiFlexGroup>
            <EuiSpacer />
            <EuiTitle size="s">
              <h3>Results</h3>
            </EuiTitle>
            {results.length ? (
              <EuiBasicTable
                tableCaption="Results in the order shown, with their relevance and events"
                items={results}
                rowProps={(r) =>
                  r.actions.click ? { style: { background: 'rgba(0, 191, 179, 0.1)' } } : {}
                }
                columns={[
                  { field: 'rank', name: '#', width: '50px' },
                  { field: 'id', name: 'Object id', width: '120px' },
                  { field: 'name', name: 'Name' },
                  {
                    field: 'rel',
                    name: head(
                      'Relevance',
                      'Click-based judgment for this query and result, 0-3. Hover a value for its meaning.'
                    ),
                    width: '100px',
                    render: (rel: number | null) => <Grade rel={rel} />,
                  },
                  {
                    name: 'Events',
                    render: (r: (typeof results)[number]) => (
                      <>
                        {r.actions.click ? (
                          <EuiBadge color="secondary" title="The user clicked this result">
                            click{r.actions.click > 1 ? ` ×${r.actions.click}` : ''}
                          </EuiBadge>
                        ) : null}
                        <ActionBadges actions={r.actions} />
                      </>
                    ),
                  },
                ]}
              />
            ) : (
              <EuiCallOut color="warning" title="This search returned no results" size="s" />
            )}
            <EuiSpacer />
            <EuiTitle size="s">
              <h3>Events</h3>
            </EuiTitle>
            <EuiBasicTable
              tableCaption="Events of this search"
              items={data.events}
              noItemsMessage="No events for this search"
              columns={[
                { field: 'timestamp', name: 'Time', render: fmtTime },
                { field: 'action_name', name: 'Action' },
                {
                  name: 'Position',
                  render: (e: UbiEvent) => e.event_attributes?.position?.ordinal ?? '—',
                },
                {
                  name: 'Object',
                  render: (e: UbiEvent) => e.event_attributes?.object?.object_id ?? '—',
                },
              ]}
            />
            {data.query && (
              <>
                <EuiSpacer />
                <EuiTitle size="s">
                  <h3>Query sent to OpenSearch</h3>
                </EuiTitle>
                <EuiCodeBlock language="json" isCopyable>
                  {(() => {
                    try {
                      return JSON.stringify(JSON.parse(data.query), null, 2);
                    } catch {
                      return data.query;
                    }
                  })()}
                </EuiCodeBlock>
              </>
            )}
          </>
        )}
      </EuiFlyoutBody>
    </EuiFlyout>
  );
}

function App({ http, notifications }: { http: HttpStart; notifications: NotificationsStart }) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [q, setQ] = useState('');
  const [client, setClient] = useState('');
  const [clientDraft, setClientDraft] = useState(''); // typed, applied on Enter
  const [range, setRange] = useState({ start: DEFAULT_GENERAL_SETTINGS.default_range, end: 'now' });
  const [page, setPage] = useState({ index: 0, size: DEFAULT_GENERAL_SETTINGS.page_size });
  const [cutoff, setCutoff] = useState(DEFAULT_GENERAL_SETTINGS.ndcg_cutoff);
  const [ready, setReady] = useState(false); // list loads once the saved defaults are applied

  const applyGeneral = (g: GeneralSettings) => {
    setRange({ start: g.default_range, end: 'now' });
    setPage({ index: 0, size: g.page_size });
    setCutoff(g.ndcg_cutoff);
  };

  useEffect(() => {
    http
      .get<SettingsResponse>(`${API_BASE}/settings`)
      .then((r) => applyGeneral(r.general))
      .catch(() => {}) // unreadable settings: keep the built-in defaults
      .finally(() => setReady(true));
  }, [http]);
  const [data, setData] = useState<SearchListResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);

  const load = useCallback(() => {
    if (!ready) return;
    setLoading(true);
    setError(null);
    http
      .get<SearchListResponse>(`${API_BASE}/searches`, {
        query: { q, client, from: range.start, to: range.end, page: page.index, size: page.size },
      })
      .then(setData)
      .catch((e) => setError(httpErrorMessage(e)))
      .finally(() => setLoading(false));
  }, [http, q, client, range, page, ready]);

  useEffect(load, [load]);

  const columns: Array<EuiBasicTableColumn<SearchRow>> = [
    {
      field: 'user_query',
      name: 'Query',
      render: (v: string, r: SearchRow) => (
        // eslint-disable-next-line @elastic/eui/require-href-for-link -- an action (opens the panel / filters), not a navigation: renders a <button>
        <EuiLink onClick={() => setSelected(r.query_id)}>{v || <i>(empty)</i>}</EuiLink>
      ),
    },
    { field: 'timestamp', name: 'Time', render: fmtTime, width: '160px' },
    {
      field: 'client_id',
      name: 'User',
      render: (v: string) => (
        // eslint-disable-next-line @elastic/eui/require-href-for-link -- an action (opens the panel / filters), not a navigation: renders a <button>
        <EuiLink
          onClick={() => {
            setClient(v);
            setClientDraft(v);
            setPage((p) => ({ ...p, index: 0 }));
          }}
        >
          {v}
        </EuiLink>
      ),
    },
    {
      field: 'results',
      name: head('Results', 'How many results the search returned (query_response_hit_ids).'),
      width: '90px',
      render: (n: number) =>
        n ? (
          n
        ) : (
          <EuiBadge color="danger" title="Zero results: the search found nothing for this query">
            0
          </EuiBadge>
        ),
    },
    {
      field: 'clicks',
      name: head('Clicks', 'Click events that came from this search.'),
      width: '80px',
    },
    {
      field: 'top_click_rank',
      name: head('Top click', 'Rank of the highest clicked result; 1 is the top of the list.'),
      width: '100px',
      render: (v: number | null) => v ?? '—',
    },
    {
      field: 'lowest_click_rank',
      name: head(
        'Lowest click',
        'Rank of the lowest clicked result: how far down the user scrolled.'
      ),
      width: '90px',
      render: (v: number | null) => v ?? '—',
    },
    {
      field: 'rr',
      name: head('RR', ABOUT.rr),
      width: '80px',
      render: (rr: number, r: SearchRow) => rrMetric(rr, r.clicks, r.top_click_rank),
    },
    {
      field: 'ndcg',
      name: head(
        `nDCG@${cutoff}`,
        `${ABOUT.ndcg} Only the top ${cutoff} results count; change it in Settings.`
      ),
      width: '95px',
      render: ndcgMetric,
    },
    {
      field: 'judged',
      name: head(
        'Judged',
        'Results that have a click-based judgment. nDCG treats the rest as irrelevant.'
      ),
      width: '80px',
      render: (n: number, r: SearchRow) => (r.results ? `${n}/${r.results}` : '—'),
    },
    {
      field: 'actions',
      name: head(
        'Other events',
        'Add-to-cart, purchase and other non-click events from this search.'
      ),
      render: (a: Record<string, number>) => <ActionBadges actions={a} />,
    },
  ];

  return (
    <EuiPage>
      <EuiPageBody>
        <EuiFlexGroup justifyContent="spaceBetween" alignItems="center">
          <EuiFlexItem grow={false}>
            <EuiTitle size="l">
              <h1>{PLUGIN_NAME}</h1>
            </EuiTitle>
          </EuiFlexItem>
          <EuiFlexItem grow={false}>
            <EuiToolTip content="Settings">
              <EuiButtonIcon
                iconType="gear"
                size="m"
                aria-label="Settings"
                onClick={() => setSettingsOpen(true)}
              />
            </EuiToolTip>
          </EuiFlexItem>
        </EuiFlexGroup>
        <EuiSpacer />
        <EuiFlexGroup>
          <EuiFlexItem>
            <EuiFieldSearch
              placeholder="Query starts with…"
              defaultValue={q}
              onSearch={(v) => {
                setQ(v);
                setPage((p) => ({ ...p, index: 0 }));
              }}
              fullWidth
            />
          </EuiFlexItem>
          <EuiFlexItem grow={false}>
            <EuiFieldSearch
              placeholder="User (client_id)"
              value={clientDraft}
              onChange={(e) => setClientDraft(e.target.value)}
              onSearch={(v) => {
                setClient(v);
                setPage((p) => ({ ...p, index: 0 }));
              }}
            />
          </EuiFlexItem>
          <EuiFlexItem grow={false}>
            <EuiSuperDatePicker
              start={range.start}
              end={range.end}
              onTimeChange={({ start, end }) => {
                setRange({ start, end });
                setPage((p) => ({ ...p, index: 0 }));
              }}
              onRefresh={load}
              isLoading={loading}
            />
          </EuiFlexItem>
        </EuiFlexGroup>
        <EuiSpacer />
        {error && <EuiCallOut color="danger" title={error} />}
        {data && (
          <EuiFlexGroup>
            <EuiFlexItem grow={false}>
              <EuiStat title={data.total} description="Searches" titleSize="s" />
            </EuiFlexItem>
            <EuiFlexItem grow={false}>
              <EuiStat
                title={
                  <Metric
                    value={data.page_mrr}
                    about="MRR over the searches listed on this page; a search nobody clicked adds 0."
                    whenEmpty="This page lists no searches."
                  />
                }
                description="MRR (this page)"
                titleSize="s"
              />
            </EuiFlexItem>
            <EuiFlexItem grow={false}>
              <EuiStat
                title={
                  <Metric
                    value={data.page_ndcg}
                    about="Average nDCG over the searches on this page that have one."
                    whenEmpty="No search on this page has a positive relevance label."
                  />
                }
                description={`nDCG@${cutoff} (this page)`}
                titleSize="s"
              />
            </EuiFlexItem>
          </EuiFlexGroup>
        )}
        <EuiSpacer />
        <EuiBasicTable
          tableCaption="Searches recorded by UBI"
          items={data?.searches ?? []}
          columns={columns}
          loading={loading}
          noItemsMessage={loading ? 'Loading…' : 'No searches in ubi_queries for these filters'}
          pagination={{
            pageIndex: page.index,
            pageSize: page.size,
            totalItemCount: Math.min(data?.total ?? 0, 10000), // from+size is capped at 10k
            pageSizeOptions: [...PAGE_SIZES],
          }}
          onChange={({ page: p }: Criteria<SearchRow>) =>
            p && setPage({ index: p.index, size: p.size })
          }
        />
        {settingsOpen && (
          <SettingsModal
            http={http}
            notifications={notifications}
            onClose={() => setSettingsOpen(false)}
            onSaved={(saved) => applyGeneral(saved.general)}
          />
        )}
        {selected && (
          <SearchFlyout
            http={http}
            queryId={selected}
            cutoff={cutoff}
            onClose={() => setSelected(null)}
          />
        )}
      </EuiPageBody>
    </EuiPage>
  );
}

export const renderApp = ({ http, notifications }: CoreStart, { element }: AppMountParameters) => {
  ReactDOM.render(<App http={http} notifications={notifications} />, element);
  return () => ReactDOM.unmountComponentAtNode(element);
};
