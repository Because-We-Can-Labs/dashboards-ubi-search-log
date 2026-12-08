/*
 * Copyright dashboards-ubi-search-log contributors
 * SPDX-License-Identifier: Apache-2.0
 */

import { CoreSetup, Plugin, PluginInitializerContext } from '../../../src/core/server';
import { defineRoutes } from './routes';

class UbiSearchLogServerPlugin implements Plugin {
  constructor(_ctx: PluginInitializerContext) {}

  public setup(core: CoreSetup) {
    defineRoutes(core.http.createRouter());
  }

  public start() {}

  public stop() {}
}

export function plugin(ctx: PluginInitializerContext) {
  return new UbiSearchLogServerPlugin(ctx);
}
