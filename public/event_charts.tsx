/*
 * Copyright dashboards-ubi-search-log contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { useEffect, useState } from 'react';
import { Axis, BarSeries, Chart, LineSeries, Position, ScaleType, Settings } from '@elastic/charts';
import { EuiCallOut, EuiSpacer, EuiText, EuiTitle } from '@elastic/eui';
import { HttpStart } from '../../../src/core/public';
import { API_BASE, EventTimeline } from '../common';
import { httpErrorMessage } from './http_error';

/** Every event type over the time range: a line per type, and a bar per type with its total. */
export function EventCharts({ http, from, to }: { http: HttpStart; from: string; to: string }) {
  const [data, setData] = useState<EventTimeline | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true; // only the newest range may set the charts
    setError(null);
    http
      .get<EventTimeline>(`${API_BASE}/events/timeline`, { query: { from, to } })
      .then((d) => live && setData(d))
      .catch((e) => {
        if (!live) return;
        setData(null);
        setError(httpErrorMessage(e));
      });
    return () => {
      live = false;
    };
  }, [http, from, to]);

  if (error)
    return (
      <EuiCallOut color="danger" title="Could not load the event charts" size="s">
        {error}
      </EuiCallOut>
    );
  if (!data || !data.totals.length) return null;
  const actions = data.totals.map((a) => a.action);
  return (
    <>
      <EuiTitle size="xs">
        <h3>Events by type</h3>
      </EuiTitle>
      <EuiText size="s" color="subdued">
        <p>
          Every event in the time range, one line per type, counted per {data.interval}. Searches
          appear twice when your application also logs them as events: once as search records (the
          queries index), once as search events. Click a type in the legend to hide it.
        </p>
      </EuiText>
      <EuiSpacer size="s" />
      <Chart size={{ height: 320 }}>
        <Settings showLegend legendPosition={Position.Right} />
        <Axis
          id="x"
          position={Position.Bottom}
          tickFormat={(t: number) => new Date(t).toLocaleDateString()}
        />
        <Axis id="y" position={Position.Left} title={`Events per ${data.interval}`} />
        {actions.map((a) => (
          <LineSeries
            key={a}
            id={a}
            name={a}
            xScaleType={ScaleType.Time}
            yScaleType={ScaleType.Linear}
            xAccessor="t"
            yAccessors={['count']}
            data={data.points.filter((p) => p.action === a)}
          />
        ))}
      </Chart>
      <EuiSpacer />
      <Chart size={{ height: Math.max(200, 28 * actions.length + 60) }}>
        <Settings rotation={90} />
        <Axis id="type" position={Position.Left} />
        <Axis id="n" position={Position.Bottom} title="Events in the range" />
        <BarSeries
          id="total"
          name="Events"
          xScaleType={ScaleType.Ordinal}
          yScaleType={ScaleType.Linear}
          xAccessor="action"
          yAccessors={['count']}
          data={data.totals}
          displayValueSettings={{ showValueLabel: true }}
        />
      </Chart>
    </>
  );
}
