/*
 * Copyright dashboards-ubi-search-log contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { MouseEvent } from 'react';

// the app's URL state (see urlState in application.tsx); relative, so it resolves on the app's path
export const sessionUrl = (id: string) => `?view=sessions&session=${encodeURIComponent(id)}`;
export const searchUrl = (id: string) => `?search=${encodeURIComponent(id)}`;

/** A link with a real href, so it opens in a new tab; a plain click stays in the app. */
export const appLink = (href: string, open: () => void) => ({
  href,
  onClick: (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    e.preventDefault();
    open();
  },
});
