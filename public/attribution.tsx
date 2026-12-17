/*
 * Copyright dashboards-ubi-visualiser contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  EuiBasicTable,
  EuiCallOut,
  EuiFlexGrid,
  EuiFlexGroup,
  EuiFlexItem,
  EuiHorizontalRule,
  EuiPanel,
  EuiProgress,
  EuiSpacer,
  EuiStat,
  EuiText,
  EuiTitle,
} from '@elastic/eui';
import { Axis, Chart, LineSeries, Position, ScaleType, Settings } from '@elastic/charts';

// shortcut: fictional numbers from the attribution concept, not read from any index; replace with
// the attribution index (ADR 0011, docs/plans/0011-attribution-tab.md) once a producer fills it
const OVERVIEW = {
  sessions: 20000,
  converted: 1000,
  multiSearch: 0.64,
  earlierCredit: 0.42,
};

const BY_CLASS = [
  { name: 'Broad discovery', last: 10, learned: 26 },
  { name: 'Category refinement', last: 15, learned: 27 },
  { name: 'Attribute refinement', last: 17, learned: 23 },
  { name: 'Brand / model search', last: 48, learned: 19 },
  { name: 'Other', last: 10, learned: 5 },
];

interface QueryRow {
  query: string;
  last: number;
  learned: number;
}
const QUERIES: QueryRow[] = [
  { query: 'running shoes', last: 12, learned: 87 },
  { query: 'waterproof shoes', last: 8, learned: 54 },
  { query: 'trail running shoes', last: 25, learned: 49 },
  { query: 'Nike Pegasus', last: 81, learned: 40 },
  { query: 'Nike Pegasus GTX', last: 65, learned: 32 },
];

const SESSION = {
  start: 0.1,
  searches: [
    {
      query: 'running shoes',
      what: 'Introduced 20 products • 2 clicks',
      p: 0.25,
      credit: 18,
    },
    {
      query: 'waterproof running shoes',
      what: 'Introduced 12 additional products • 3 clicks',
      p: 0.55,
      credit: 35,
    },
    {
      query: 'Nike running shoes',
      what: 'High overlap with previous results • No clicks',
      p: 0.45,
      credit: 0,
    },
    {
      query: 'Nike Pegasus trail GTX',
      what: '2 product clicks • Later purchase',
      p: 0.85,
      credit: 47,
    },
  ],
};

const PATTERNS = [
  { name: 'Broad search → Refinement → Click', rate: 12.4, sessions: 2500 },
  { name: 'Search → Click → Search → Click', rate: 8.7, sessions: 3000 },
  { name: 'Single search → Click', rate: 5.2, sessions: 6000 },
  {
    name: 'Repeated searches with overlapping results',
    rate: 1.6,
    sessions: 4000,
  },
  { name: 'Multiple searches without clicks', rate: 0.4, sessions: 2000 },
];

const ACTIONS = [
  {
    n: 87,
    title: 'Undervalued discovery queries',
    text: 'Add high-assisted-credit queries to a Quepid relevance evaluation dataset.',
  },
  {
    n: 32,
    title: 'Unproductive query transitions',
    text: 'Investigate high result overlap and negative predicted conversion changes.',
  },
  {
    n: 14,
    title: 'Product categories with insufficient diversity',
    text: 'Evaluate diversification strategies across consecutive searches.',
  },
  {
    n: 23,
    title: 'Query clusters with missing product discovery',
    text: 'Inspect why eventually purchased products did not appear in earlier relevant searches.',
  },
];

const EVALUATION = [
  ['nDCG@10', 'Contribution to successful discovery'],
  ['Click-through rate', 'Direct and assisted conversion credit'],
  ['Zero-result rate', 'Journey friction'],
  ['Result diversity', 'Cross-query product novelty'],
  ['Query relevance', 'Contribution to intent resolution'],
  ['Individual query', 'Complete shopping journey'],
].map(([traditional, journey]) => ({ traditional, journey }));

const pct = (v: number) => `${Math.round(v * 100)}%`;
const signed = (v: number) => (v > 0 ? `+${v}` : `${v}`);

function Section({
  title,
  about,
  children,
}: {
  title: string;
  about: string;
  children: React.ReactNode;
}) {
  return (
    <>
      <EuiTitle size="s">
        <h2>{title}</h2>
      </EuiTitle>
      <EuiText size="s" color="subdued">
        <p>{about}</p>
      </EuiText>
      <EuiSpacer size="m" />
      {children}
      <EuiHorizontalRule />
    </>
  );
}

function Bar({
  label,
  value,
  max,
  color,
}: {
  label: string;
  value: number;
  max: number;
  color: string;
}) {
  return (
    <EuiProgress
      value={value}
      max={max}
      color={color}
      size="m"
      label={label}
      valueText={`${value}%`}
    />
  );
}

function Overview() {
  return (
    <Section
      title="Search attribution"
      about="Which search interactions contribute to successful product discovery, and which deserve investigation?"
    >
      <EuiFlexGrid columns={4}>
        <EuiFlexItem>
          <EuiPanel hasBorder>
            <EuiStat
              title={OVERVIEW.sessions.toLocaleString()}
              description="Search sessions"
              titleSize="m"
            />
          </EuiPanel>
        </EuiFlexItem>
        <EuiFlexItem>
          <EuiPanel hasBorder>
            <EuiStat
              title={OVERVIEW.converted.toLocaleString()}
              description="Converted sessions"
              titleSize="m"
            />
          </EuiPanel>
        </EuiFlexItem>
        <EuiFlexItem>
          <EuiPanel hasBorder>
            <EuiStat
              title={pct(OVERVIEW.multiSearch)}
              description="Multi-search conversions"
              titleSize="m"
            />
          </EuiPanel>
        </EuiFlexItem>
        <EuiFlexItem>
          <EuiPanel hasBorder>
            <EuiStat
              title={pct(OVERVIEW.earlierCredit)}
              description="Credit to earlier searches"
              titleSize="m"
            />
          </EuiPanel>
        </EuiFlexItem>
      </EuiFlexGrid>
      <EuiSpacer />
      <EuiPanel hasBorder>
        <EuiTitle size="xs">
          <h3>Conversion credit by query type</h3>
        </EuiTitle>
        <EuiSpacer size="m" />
        {BY_CLASS.map((c) => (
          <EuiFlexGroup key={c.name} alignItems="center" responsive={false}>
            <EuiFlexItem grow={2}>
              <EuiText size="s">{c.name}</EuiText>
            </EuiFlexItem>
            <EuiFlexItem grow={5}>
              <Bar label="Last search" value={c.last} max={50} color="subdued" />
              <EuiSpacer size="xs" />
              <Bar label="ML attribution" value={c.learned} max={50} color="success" />
              <EuiSpacer size="s" />
            </EuiFlexItem>
          </EuiFlexGroup>
        ))}
      </EuiPanel>
      <EuiSpacer />
      <EuiCallOut color="success" title="Discovery is undervalued by last-search attribution">
        <p>
          Broad discovery and refinement receive 76% of learned conversion credit, compared with 42%
          under last-search attribution.
        </p>
      </EuiCallOut>
      <EuiSpacer size="s" />
      <EuiText size="xs" color="subdued">
        <p>
          One normalized credit per converted session. Model-derived credit is not a causal
          estimate. The earlier-search share refers to position in the journey, not query type.
        </p>
      </EuiText>
    </Section>
  );
}

function QueryContribution() {
  const rows = [...QUERIES].sort((a, b) => b.learned - b.last - (a.learned - a.last));
  return (
    <Section
      title="Discover undervalued queries"
      about="Searches that look unsuccessful on their own but matter in the model's predictions of successful journeys."
    >
      <EuiPanel hasBorder>
        <EuiBasicTable<QueryRow>
          tableCaption="Queries ranked by learned conversion credit"
          items={rows}
          columns={[
            { field: 'query', name: 'Query' },
            { field: 'last', name: 'Last search', align: 'right' },
            { field: 'learned', name: 'ML credit', align: 'right' },
            {
              name: 'Difference',
              align: 'right',
              render: (r: QueryRow) => (
                <EuiText size="s" color={r.learned > r.last ? 'success' : 'subdued'}>
                  <strong>{signed(r.learned - r.last)}</strong>
                </EuiText>
              ),
            },
          ]}
        />
      </EuiPanel>
      <EuiSpacer />
      <EuiCallOut color="success" title={`Undervalued discovery query: ${rows[0].query}`}>
        <p>
          This query often appears early in successful journeys, even though it rarely immediately
          precedes a purchase.
        </p>
      </EuiCallOut>
      <EuiSpacer />
      <EuiText size="s">
        <h4>How a search engineer uses this</h4>
        <ul>
          <li>
            <strong>Prioritize relevance evaluation:</strong> add high-assisted-credit queries to a
            Quepid case.
          </li>
          <li>
            <strong>Investigate result sets:</strong> compare the products found by early and late
            searches.
          </li>
          <li>
            <strong>Validate improvements:</strong> use relevance judgments and controlled
            experiments to test changes.
          </li>
        </ul>
      </EuiText>
    </Section>
  );
}

function SessionExplorer() {
  const points = [
    { x: 'Start', p: SESSION.start * 100 },
    ...SESSION.searches.map((s, i) => ({ x: `Q${i + 1}`, p: s.p * 100 })),
  ];
  return (
    <Section
      title="Explain a shopping journey"
      about="How the predicted conversion probability changes with each search of one session."
    >
      <EuiPanel hasBorder>
        <EuiFlexGroup justifyContent="spaceBetween" responsive={false}>
          <EuiFlexItem grow={false}>
            <EuiTitle size="xs">
              <h3>Session explorer</h3>
            </EuiTitle>
            <EuiText size="s" color="subdued">
              4 searches • 7 product clicks • 1 purchase
            </EuiText>
          </EuiFlexItem>
          <EuiFlexItem grow={false}>
            <EuiText size="s" color="success">
              <strong>PURCHASED</strong>
            </EuiText>
          </EuiFlexItem>
        </EuiFlexGroup>
        <EuiSpacer size="m" />
        <Chart size={{ height: 240 }}>
          <Settings showLegend={false} />
          <Axis id="x" position={Position.Bottom} />
          <Axis
            id="y"
            position={Position.Left}
            title="Predicted conversion probability"
            domain={{ min: 0, max: 100 }}
            tickFormat={(v) => `${v}%`}
          />
          <LineSeries
            id="p"
            name="Predicted conversion probability"
            color="#54B399"
            xScaleType={ScaleType.Ordinal}
            yScaleType={ScaleType.Linear}
            xAccessor="x"
            yAccessors={['p']}
            data={points}
          />
        </Chart>
      </EuiPanel>
      <EuiSpacer size="m" />
      {SESSION.searches.map((s, i) => {
        const delta = Math.round((s.p - (i ? SESSION.searches[i - 1].p : SESSION.start)) * 100);
        return (
          <EuiPanel hasBorder paddingSize="s" key={s.query} style={{ marginBottom: 8 }}>
            <EuiFlexGroup alignItems="center" responsive={false}>
              <EuiFlexItem grow={false}>
                <EuiText size="s" color="subdued">
                  <strong>{i + 1}</strong>
                </EuiText>
              </EuiFlexItem>
              <EuiFlexItem>
                <EuiText size="s">
                  <strong>{s.query}</strong>
                  <br />
                  <span style={{ color: 'inherit' }}>{s.what}</span>
                  <br />
                  Allocated conversion credit: {s.credit}%
                </EuiText>
              </EuiFlexItem>
              <EuiFlexItem grow={false}>
                <EuiText color={delta < 0 ? 'danger' : 'success'}>
                  <strong>{signed(delta)} pp</strong>
                </EuiText>
              </EuiFlexItem>
            </EuiFlexGroup>
          </EuiPanel>
        );
      })}
      <EuiSpacer size="s" />
      <EuiCallOut color="success" title="What this reveals">
        <p>
          The second search looks useful even though the purchase follows the fourth. The third is
          worth investigating as possible friction. Positive probability changes allocate credit;
          negative changes are shown separately.
        </p>
      </EuiCallOut>
    </Section>
  );
}

function JourneyPatterns() {
  return (
    <Section
      title="Productive or unproductive?"
      about="Journey sequences, result diversity and observed conversion rates, to spot possible search friction."
    >
      <EuiPanel hasBorder>
        <EuiTitle size="xs">
          <h3>Observed conversion rate by journey pattern</h3>
        </EuiTitle>
        <EuiSpacer size="m" />
        {PATTERNS.map((p) => (
          <div key={p.name}>
            <EuiProgress
              value={p.rate}
              max={15}
              size="m"
              color={p.rate >= 8 ? 'success' : p.rate >= 5 ? 'subdued' : 'danger'}
              label={p.name}
              valueText={`${p.rate}%`}
            />
            <EuiText size="xs" color="subdued">
              {p.sessions.toLocaleString()} sessions
            </EuiText>
            <EuiSpacer size="m" />
          </div>
        ))}
        <EuiText size="xs" color="subdued">
          Differences can reflect customer intent as well as search quality.
        </EuiText>
      </EuiPanel>
      <EuiSpacer />
      <EuiText size="s">
        <h4>Questions to investigate</h4>
        <ul>
          <li>Does query reformulation help users discover relevant products?</li>
          <li>Do repeated result sets create friction?</li>
          <li>Is result diversity associated with successful exploration?</li>
          <li>
            Do multiple searches represent productive exploration or unsuccessful attempts to find
            something?
          </li>
        </ul>
      </EuiText>
    </Section>
  );
}

function Improvement() {
  return (
    <Section
      title="Turn insights into action"
      about="Attribution should help prioritize search experiments, not just produce another conversion report."
    >
      <EuiFlexGrid columns={2}>
        {ACTIONS.map((a) => (
          <EuiFlexItem key={a.title}>
            <EuiPanel hasBorder>
              <EuiStat title={a.n} description={a.title} titleSize="m" titleColor="success" />
              <EuiText size="s" color="subdued">
                {a.text}
              </EuiText>
            </EuiPanel>
          </EuiFlexItem>
        ))}
      </EuiFlexGrid>
      <EuiSpacer />
      <EuiPanel hasBorder>
        <EuiTitle size="xs">
          <h3>From attribution to search evaluation</h3>
        </EuiTitle>
        <EuiBasicTable
          tableCaption="Traditional and journey-aware search evaluation"
          items={EVALUATION}
          columns={[
            { field: 'traditional', name: 'Traditional search evaluation' },
            { field: 'journey', name: 'Journey-aware evaluation' },
          ]}
        />
      </EuiPanel>
      <EuiSpacer />
      <EuiCallOut color="primary" title="Model diagnostics are essential">
        <p>
          Display prediction quality, calibration, sample sizes and attribution stability. Compare
          against simple baselines and validate interventions with controlled experiments.
        </p>
      </EuiCallOut>
    </Section>
  );
}

/** Preview of the Attribution tab (ADR 0011), on fictional data. */
export function AttributionView() {
  return (
    <>
      <EuiCallOut color="warning" iconType="beaker" title="Preview with fictional data">
        <p>
          Every number on this tab is made up, to show the planned views. Nothing is read from your
          indices yet. Credit will come from an attribution index filled by an offline model.
        </p>
      </EuiCallOut>
      <EuiSpacer />
      <Overview />
      <QueryContribution />
      <SessionExplorer />
      <JourneyPatterns />
      <Improvement />
    </>
  );
}
