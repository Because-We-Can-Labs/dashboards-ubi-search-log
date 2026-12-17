/*
 * Copyright dashboards-ubi-visualiser contributors
 * SPDX-License-Identifier: Apache-2.0
 */

// OpenSearch Dashboards' shared lint rules, as the plugin generator sets them up.
// Run from the OSD checkout: build.sh does it.
const osdConfig = require('@elastic/eslint-config-kibana');

const LICENSE_HEADER = `
/*
 * Copyright dashboards-ubi-visualiser contributors
 * SPDX-License-Identifier: Apache-2.0
 */
`;
const { eui } = require('@elastic/eslint-config-kibana/extras');

module.exports = [
  ...osdConfig,
  ...eui,
  {
    rules: {
      '@osd/eslint/require-license-header': ['error', { licenses: [LICENSE_HEADER] }],
      // these two autofix to props (announceOnMount, disableScreenReaderOutput) that the
      // OUI bundled with Dashboards 3.10 does not have, which then fails the type check
      '@elastic/eui/callout-announce-on-mount': 'off',
      '@elastic/eui/sr-output-disabled-tooltip': 'off',
    },
  },
];
