/*
 * Copyright dashboards-ubi-search-log contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  EuiAccordion,
  EuiBasicTable,
  EuiCallOut,
  EuiFlexGroup,
  EuiFlexGrid,
  EuiFlexItem,
  EuiLink,
  EuiPanel,
  EuiProgress,
  EuiSelect,
  EuiSpacer,
  EuiSuperDatePicker,
  EuiText,
  EuiTextColor,
  EuiTitle,
} from '@elastic/eui';
import { Axis, Chart, LineSeries, Position, ScaleType, Settings } from '@elastic/charts';
import { HttpStart } from '../../../src/core/public';
import {
  API_BASE,
  CURVE_MIN_SESSIONS,
  DiscoveryResponse,
  DiversityCohort,
  DiversityDifference,
  DiversityMetric,
  DiversityPosition,
  DiversityResponse,
} from '../common';
import { appLink, sessionUrl } from './links';
import { httpErrorMessage } from './http_error';
import { fmtDuration } from './sessions';

const num = (v: number | null) => (v == null ? '—' : String(v));
const pct = (v: number | null) => (v == null ? '—' : `${Math.round(v * 100)}%`);

const METRIC_NAMES: Record<DiversityMetric, string> = {
  median_distinct: 'Median distinct products',
  repeat_ratio: 'Repeat ratio',
  novelty: 'Avg novelty',
  all_new: 'All new',
  identical: 'Identical to previous',
  partial: 'Partial overlap',
};
const fmt = (m: DiversityMetric, v: number | null) => (m === 'median_distinct' ? num(v) : pct(v));
const signed = (m: DiversityMetric, v: number) =>
  `${v > 0 ? '+' : ''}${m === 'median_distinct' ? String(Math.round(v)) : `${(v * 100).toFixed(1)} pts`}`;

/** One metric for sessions with and without the event: two bars and the 95% range. */
function MetricCard({
  d,
  a,
  b,
  event,
}: {
  d: DiversityDifference;
  a: DiversityCohort;
  b: DiversityCohort;
  event: string;
}) {
  const x = a[d.metric] as number | null;
  const y = b[d.metric] as number | null;
  const max = d.metric === 'median_distinct' ? Math.max(x ?? 0, y ?? 0, 1) : 1;
  const row = (label: string, v: number | null, color: 'primary' | 'subdued') => (
    <>
      <EuiFlexGroup justifyContent="spaceBetween" gutterSize="s" responsive={false}>
        <EuiFlexItem grow={false}>
          <EuiText size="s">{label}</EuiText>
        </EuiFlexItem>
        <EuiFlexItem grow={false}>
          <EuiText size="s">
            <strong>{fmt(d.metric, v)}</strong>
          </EuiText>
        </EuiFlexItem>
      </EuiFlexGroup>
      <EuiProgress value={v ?? 0} max={max} color={color} size="m" />
      <EuiSpacer size="s" />
    </>
  );
  return (
    <EuiPanel hasBorder>
      <EuiTitle size="xxs">
        <h4>{METRIC_NAMES[d.metric]}</h4>
      </EuiTitle>
      <EuiSpacer size="s" />
      {row(`With ${event}`, x, 'primary')}
      {row(`Without ${event}`, y, 'subdued')}
      <EuiText size="xs" color={d.real ? 'default' : 'subdued'}>
        {d.real ? 'Likely a real difference' : 'Could be chance'}: 95% range{' '}
        {signed(d.metric, d.low)} to {signed(d.metric, d.high)}
      </EuiText>
    </EuiPanel>
  );
}

/** The cards and the plain-language findings, when the sessions are split by an event. */
function Comparison({ data, event }: { data: DiversityResponse; event: string }) {
  const [a, b] = data.cohorts;
  if (!event || !data.differences.length) return null;
  const real = data.differences.filter((d) => d.real);
  const unclear = data.differences.filter((d) => !d.real);
  const finding = (d: DiversityDifference) =>
    `${METRIC_NAMES[d.metric]} is ${d.low > 0 ? 'higher' : 'lower'} with ${event}: ${fmt(
      d.metric,
      a[d.metric] as number | null
    )} vs ${fmt(d.metric, b[d.metric] as number | null)} without.`;
  return (
    <>
      <EuiTitle size="xs">
        <h3>What the results show</h3>
      </EuiTitle>
      <EuiText size="s" color="subdued">
        <p>
          {a.sessions} sessions with {event} vs {b.sessions} without ({a.later_searches} vs{' '}
          {b.later_searches} later searches).
        </p>
      </EuiText>
      <EuiSpacer size="s" />
      <EuiFlexGrid columns={3}>
        {data.differences.map((d) => (
          <EuiFlexItem key={d.metric}>
            <MetricCard d={d} a={a} b={b} event={event} />
          </EuiFlexItem>
        ))}
      </EuiFlexGrid>
      <EuiSpacer />
      <EuiText size="s">
        {real.length ? (
          <>
            <p>
              Compared with sessions without {event}, sessions with {event}:
            </p>
            <ul>
              {real.map((d) => (
                <li key={d.metric}>{finding(d)}</li>
              ))}
            </ul>
          </>
        ) : (
          <p>No metric differs clearly between sessions with and without {event}.</p>
        )}
        {unclear.length > 0 && (
          <p>
            Not clearly different (could be chance):{' '}
            {unclear.map((d) => METRIC_NAMES[d.metric].toLowerCase()).join(', ')}.
          </p>
        )}
        <p>
          <em>
            A difference describes behaviour; it does not show that the searches led to the {event}.
          </em>
        </p>
      </EuiText>
      <EuiSpacer />
    </>
  );
}

/** Where the products of the chosen event were first returned by a search in their session. */
function FirstDiscovery({ d, event }: { d: DiscoveryResponse; event: string }) {
  const share = (n: number, of: number) => (of ? ` (${Math.round((n / of) * 100)}%)` : '');
  const bars = (title: string, rows: Array<{ bucket: string; events: number }>, label: string) => (
    <EuiPanel hasBorder>
      <EuiTitle size="xxs">
        <h4>{title}</h4>
      </EuiTitle>
      <EuiSpacer size="s" />
      {rows.map((r) => (
        <div key={r.bucket}>
          <EuiFlexGroup justifyContent="spaceBetween" gutterSize="s" responsive={false}>
            <EuiFlexItem grow={false}>
              <EuiText size="s">
                {label} {r.bucket}
              </EuiText>
            </EuiFlexItem>
            <EuiFlexItem grow={false}>
              <EuiText size="s">
                <strong>{r.events}</strong>
                {share(r.events, d.returned)}
              </EuiText>
            </EuiFlexItem>
          </EuiFlexGroup>
          <EuiProgress value={r.events} max={Math.max(d.returned, 1)} color="primary" size="s" />
          <EuiSpacer size="s" />
        </div>
      ))}
    </EuiPanel>
  );
  return (
    <>
      <EuiTitle size="xs">
        <h3>Where {event} products were first found by search</h3>
      </EuiTitle>
      <EuiText size="s" color="subdued">
        <p>
          For every {event} in the time range: did a search earlier in the same session return that
          product, and which search was the first? Only strictly earlier searches count; a returned
          product may not have been looked at.
        </p>
      </EuiText>
      <EuiSpacer size="s" />
      <EuiFlexGrid columns={3}>
        {(
          [
            ['No search before it in the session', d.no_search_before],
            ['Searches before it, none returned the product', d.not_returned],
            ['An earlier search returned the product', d.returned],
          ] as const
        ).map(([label, n]) => (
          <EuiFlexItem key={label}>
            <EuiPanel hasBorder>
              <EuiText size="s">{label}</EuiText>
              <EuiTitle size="s">
                <p>
                  {n}
                  <EuiTextColor color="subdued">
                    <small>
                      {' '}
                      of {d.events}
                      {share(n, d.events)}
                    </small>
                  </EuiTextColor>
                </p>
              </EuiTitle>
            </EuiPanel>
          </EuiFlexItem>
        ))}
      </EuiFlexGrid>
      {d.returned > 0 && (
        <>
          <EuiSpacer />
          <EuiFlexGrid columns={3}>
            <EuiFlexItem>
              {bars('Which search first returned it', d.first_search, 'Search #')}
            </EuiFlexItem>
            <EuiFlexItem>
              {bars(`Searches between that one and the ${event}`, d.searches_after, '')}
            </EuiFlexItem>
            <EuiFlexItem>
              <EuiPanel hasBorder>
                <EuiTitle size="xxs">
                  <h4>Median time from that search to the {event}</h4>
                </EuiTitle>
                <EuiSpacer size="s" />
                <EuiTitle size="s">
                  <p>{d.median_ms == null ? '—' : fmtDuration(d.median_ms)}</p>
                </EuiTitle>
              </EuiPanel>
            </EuiFlexItem>
          </EuiFlexGrid>
        </>
      )}
    </>
  );
}

const cohortColumns = [
  { field: 'name', name: 'Cohort', width: '220px' },
  { field: 'sessions', name: 'Sessions', width: '90px' },
  { field: 'median_searches', name: 'Median searches', width: '100px', render: num },
  { field: 'median_distinct', name: 'Median distinct products', width: '120px', render: num },
  { field: 'repeat_ratio', name: 'Repeat ratio', width: '90px', render: pct },
  { field: 'later_searches', name: 'Later searches', width: '90px' },
  { field: 'novelty', name: 'Avg novelty', width: '80px', render: pct },
  { field: 'all_new', name: 'All new', width: '80px', render: pct },
  { field: 'identical', name: 'Identical to previous', width: '100px', render: pct },
  { field: 'partial', name: 'Partial overlap', width: '90px', render: pct },
];

/** How varied the results of successive searches in a session are, by cohort. */
export function DiversityView({
  http,
  defaultRange,
  onOpenSession,
}: {
  http: HttpStart;
  defaultRange: string;
  onOpenSession: (id: string) => void; // opens a session's panel in the Sessions tab
}) {
  const [range, setRange] = useState({ start: defaultRange, end: 'now' });
  const [actions, setActions] = useState<string[]>([]);
  const [event, setEvent] = useState<string | null>(null); // null until the actions are known
  const [data, setData] = useState<DiversityResponse | null>(null);
  const [found, setFound] = useState<DiscoveryResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => setRange({ start: defaultRange, end: 'now' }), [defaultRange]);
  useEffect(() => {
    http
      .get<string[]>(`${API_BASE}/events/actions`, { query: { linked: false } })
      .then((a) => {
        setActions(a);
        setEvent(a.includes('purchase') ? 'purchase' : '');
      })
      .catch(() => setEvent('')); // no events index: no split
  }, [http]);

  const latest = useRef(0); // only the newest request may set the report
  const load = useCallback(() => {
    if (event === null) return;
    const call = ++latest.current;
    setLoading(true);
    setError(null);
    const query = { from: range.start, to: range.end, event };
    Promise.all([
      http.get<DiversityResponse>(`${API_BASE}/diversity`, { query }),
      event ? http.get<DiscoveryResponse>(`${API_BASE}/discovery`, { query }) : null,
    ])
      .then(([d, f]) => {
        if (call !== latest.current) return;
        setData(d);
        setFound(f);
      })
      .catch((e) => call === latest.current && setError(httpErrorMessage(e)))
      .finally(() => call === latest.current && setLoading(false));
  }, [http, range, event]);
  useEffect(load, [load]);

  const positionColumns = [
    { field: 'position', name: 'Search #', width: '90px' },
    { field: 'searches', name: 'Searches', width: '90px' },
    { field: 'novelty', name: 'Avg novelty', width: '90px', render: pct },
    { field: 'identical', name: 'Identical to previous', width: '160px', render: pct },
    {
      field: 'examples',
      name: 'Example sessions with exactly that many searches (6+: six or more)',
      render: (ids: string[]) =>
        ids.map((id) => (
          <EuiLink
            key={id}
            {...appLink(sessionUrl(id), () => onOpenSession(id))}
            title={id}
            style={{ marginRight: 12 }}
          >
            {id.slice(0, 12)}
          </EuiLink>
        )),
    },
  ];

  return (
    <>
      <EuiFlexGroup wrap>
        <EuiFlexItem grow={false}>
          <EuiSelect
            aria-label="Split sessions by this event"
            value={event ?? ''}
            options={[
              { value: '', text: 'No split' },
              ...actions.map((a) => ({ value: a, text: `Split by ${a}` })),
            ]}
            onChange={(e) => setEvent(e.target.value)}
          />
        </EuiFlexItem>
        <EuiFlexItem>
          <EuiSuperDatePicker
            start={range.start}
            end={range.end}
            onTimeChange={({ start, end }) => setRange({ start, end })}
            onRefresh={load}
            isLoading={loading}
          />
        </EuiFlexItem>
      </EuiFlexGroup>
      <EuiSpacer />
      {error && <EuiCallOut color="danger" title={error} />}
      <EuiAccordion id="diversityHelp" buttonContent="What this tab shows and how to read it">
        <EuiSpacer size="s" />
        <EuiText size="s">
          <p>
            When someone searches several times in one session, do the later searches show them new
            products, or the same ones again? This tab answers that for every session in the time
            range with 2 or more searches that returned a result list. It tells apart three
            patterns:
          </p>
          <ul>
            <li>
              <strong>Moving on</strong>: a later search shows mostly products the session has not
              seen yet (high novelty). The person may have moved to another need.
            </li>
            <li>
              <strong>Rewording</strong>: a later search shares some products with the one before it
              (partial overlap). The person may be refining the same need.
            </li>
            <li>
              <strong>Going back</strong>: a later search shows exactly what the one before it
              showed (identical), or products an earlier search already showed (low novelty).
            </li>
          </ul>
          <p>
            <strong>Example.</strong> A session searches 4 times. Search 1 returns A B C D. Search 2
            returns E F G H: all new, novelty 100%. Search 3 returns E F G H again: identical to the
            previous one, novelty 0%. Search 4 returns A B X Y: only X and Y are new, novelty 50%,
            and it shares nothing with search 3.
          </p>
          <p>The terms used in the tables:</p>
          <ul>
            <li>
              <strong>Novelty</strong> of one search: the share of its products that no earlier
              search in the same session returned. 100% = all new, 0% = all seen before.{' '}
              <strong>Avg novelty</strong> averages that over the later searches.
            </li>
            <li>
              <strong>All new</strong>: the share of later searches with novelty 100%. Avg novelty
              70% with All new 60% means most searches bring only new products, and the rest mostly
              repeat.
            </li>
            <li>
              <strong>Identical to previous / partial overlap</strong>: compares a search only with
              the search just before it: exactly the same products, or some in common.
            </li>
            <li>
              <strong>Repeat ratio</strong>: of all the products a session&apos;s searches returned,
              the share an earlier search in it had already returned.
            </li>
            <li>
              <strong>Later searches</strong>: every search after a session&apos;s first; the
              novelty and overlap columns are averages over these.
            </li>
          </ul>
          <p>
            <strong>Comparing groups.</strong> The first table splits sessions by the event chosen
            above, for example sessions with a purchase and without. The second table follows
            searches by their order in the session: if people narrowed down one need, novelty would
            fall from the 2nd search to the 6th.
          </p>
          <p>
            <strong>How it is computed.</strong> Searches whose result list is empty or not recorded
            are left out. Results are compared as sets of products, ignoring their order. Avg
            novelty, all new, identical and partial overlap are averaged over later searches; repeat
            ratio is computed per session, then averaged over sessions.
          </p>
          <p>
            <strong>Is a difference real?</strong> Each card shows a 95% range for the difference
            between the two groups, found by resampling whole sessions 1000 times. When the range
            includes 0, the difference could be chance.
          </p>
          <p>
            <strong>Limits.</strong> A product counts as seen when a search returned it, whether or
            not it was looked at. The numbers describe behaviour: a difference between groups does
            not show that one caused the other.
          </p>
        </EuiText>
      </EuiAccordion>
      <EuiSpacer />
      {data && event && <Comparison data={data} event={event} />}
      <EuiTitle size="xs">
        <h3>Sessions with and without the event</h3>
      </EuiTitle>
      <EuiSpacer size="s" />
      <EuiBasicTable<DiversityCohort>
        tableCaption="Result diversity by cohort"
        items={data?.cohorts ?? []}
        columns={cohortColumns}
        loading={loading}
        noItemsMessage={loading ? 'Loading…' : 'No sessions with 2+ searches in this range'}
      />
      <EuiSpacer />
      <EuiTitle size="xs">
        <h3>Searches by their order in the session: does a later search bring new products?</h3>
      </EuiTitle>
      <EuiText size="s" color="subdued">
        <p>
          Row 3 averages every session&apos;s 3rd search, and so on. Searches = how many sessions
          got that far.
        </p>
      </EuiText>
      <EuiSpacer size="s" />
      <EuiBasicTable<DiversityPosition>
        tableCaption="Novelty by position of the search in the session"
        items={data?.positions ?? []}
        columns={positionColumns}
        loading={loading}
        noItemsMessage={loading ? 'Loading…' : 'No later searches in this range'}
      />
      {data && data.curve.length > 0 && (
        <>
          <EuiSpacer />
          <EuiTitle size="xs">
            <h3>Discovery curve: products seen as the session goes on</h3>
          </EuiTitle>
          <EuiText size="s" color="subdued">
            <p>
              Mean distinct products a session had been shown after its 1st, 2nd, 3rd … search. Each
              point averages the sessions that got that far (fewer than {CURVE_MIN_SESSIONS}: left
              out), so later points describe longer sessions only. A flattening curve means later
              searches mostly show products seen before.
            </p>
          </EuiText>
          <EuiSpacer size="s" />
          <Chart size={{ height: 280 }}>
            <Settings showLegend legendPosition={Position.Right} />
            <Axis id="x" position={Position.Bottom} title="After search #" />
            <Axis id="y" position={Position.Left} title="Distinct products seen (mean)" />
            {[...new Set(data.curve.map((p) => p.cohort))].map((cohort, k) => (
              <LineSeries
                key={cohort}
                id={cohort}
                name={cohort}
                color={k === 0 ? '#54B399' : '#6092C0'} // EUI vis palette: one colour per group
                xScaleType={ScaleType.Linear}
                yScaleType={ScaleType.Linear}
                xAccessor="search"
                yAccessors={['distinct']}
                data={data.curve.filter((p) => p.cohort === cohort)}
              />
            ))}
          </Chart>
        </>
      )}
      {found && event && (
        <>
          <EuiSpacer />
          <FirstDiscovery d={found} event={event} />
        </>
      )}
    </>
  );
}
