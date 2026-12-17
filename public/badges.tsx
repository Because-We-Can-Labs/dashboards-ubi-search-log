/*
 * Copyright dashboards-ubi-visualiser contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { EuiBadge } from '@elastic/eui';

/** One badge per action_name with its count; `of` says whose events they are. */
export function ActionBadges({
  actions,
  of = 'this search',
}: {
  actions: Record<string, number>;
  of?: string;
}) {
  return (
    <>
      {Object.entries(actions).map(([name, n]) => (
        <EuiBadge
          key={name}
          color={name === 'purchase' ? 'accent' : name === 'click' ? 'secondary' : 'primary'}
          title={`${n} ${name} event${n > 1 ? 's' : ''} of ${of}`}
        >
          {name} {n > 1 ? `×${n}` : ''}
        </EuiBadge>
      ))}
    </>
  );
}
