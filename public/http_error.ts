/*
 * Copyright dashboards-ubi-visualiser contributors
 * SPDX-License-Identifier: Apache-2.0
 */

/** The message of a failed http call: the server's body.message if it sent one. */
export function httpErrorMessage(e: unknown): string {
  const body = (e as { body?: { message?: unknown } } | null)?.body;
  if (typeof body?.message === 'string') return body.message;
  return e instanceof Error ? e.message : String(e);
}
