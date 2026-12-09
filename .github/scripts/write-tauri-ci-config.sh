#!/usr/bin/env bash
set -euo pipefail

output_path=${1:?Usage: write-tauri-ci-config.sh <output-path>}
: "${FERROTUNE_APP_VERSION_NAME:?FERROTUNE_APP_VERSION_NAME is required}"

mkdir -p "$(dirname "$output_path")"

node - "$output_path" <<'NODE'
const fs = require('fs');

const outputPath = process.argv[2];
const version = process.env.FERROTUNE_APP_VERSION_NAME;

if (!version) {
  throw new Error('FERROTUNE_APP_VERSION_NAME is required');
}

const config = {
  version,
  build: {
    beforeBuildCommand: '',
  },
};

fs.writeFileSync(outputPath, `${JSON.stringify(config, null, 2)}\n`);
NODE

echo "Wrote $output_path"
