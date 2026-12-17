#!/usr/bin/env bash
# Copyright dashboards-ubi-visualiser contributors
# SPDX-License-Identifier: Apache-2.0
#
# Build ubi_visualiser into build/ubiVisualiser-<plugin version>-osd-$OSD_VERSION.zip.
# The plugin only builds inside an OSD source checkout of that exact version: this
# copies the source there, runs the tests, type-checks and builds.
set -euo pipefail
OSD_VERSION=${OSD_VERSION:-3.10.0}
OSD_DIR=${OSD_DIR:-$HOME/work/osd/OpenSearch-Dashboards-$OSD_VERSION}
HERE=$(cd "$(dirname "$0")" && pwd)
DEST="$OSD_DIR/plugins/ubi_visualiser"

if [ ! -d "$OSD_DIR/node_modules" ]; then
  echo "need a bootstrapped checkout at $OSD_DIR:" >&2
  echo "  git clone --depth 1 --branch $OSD_VERSION https://github.com/opensearch-project/OpenSearch-Dashboards $OSD_DIR" >&2
  echo "  cd $OSD_DIR && nvm use && yarn osd bootstrap" >&2
  exit 1
fi

mkdir -p "$DEST"
rsync -a --delete --exclude build --exclude target --exclude .git --exclude .github --exclude build.sh \
  --exclude node_modules "$HERE/" "$DEST/"

cd "$OSD_DIR"
# locally pick the checkout's Node via nvm; CI sets Node up itself
if [ -z "${CI:-}" ] && [ -s "$HOME/.nvm/nvm.sh" ]; then source "$HOME/.nvm/nvm.sh" && nvm use >/dev/null; fi
(cd "$DEST" && yarn install --frozen-lockfile --ignore-scripts --silent)   # the plugin's own deps (Claude SDK)
node scripts/jest --roots "$DEST"   # only this plugin; never the whole OSD suite, it wipes plugins/
node node_modules/.bin/tsc -p "plugins/ubi_visualiser/tsconfig.json" --noEmit
(cd "$DEST" && node ../../node_modules/.bin/eslint --max-warnings 0 .)
cd "$DEST"
node ../../scripts/plugin_helpers build --opensearch-dashboards-version "$OSD_VERSION"
# name the zip after both versions: plugin_helpers only puts the Dashboards one in it
VERSION=$(node -p 'require("./opensearch_dashboards.json").version')
ZIP="$HERE/build/ubiVisualiser-$VERSION-osd-$OSD_VERSION.zip"
mkdir -p "$HERE/build"
rm -f "$HERE/build/ubiVisualiser-"*"$OSD_VERSION.zip"   # one zip per Dashboards version, so a glob finds it
cp build/ubiVisualiser-"$OSD_VERSION".zip "$ZIP"
echo "built $ZIP"
