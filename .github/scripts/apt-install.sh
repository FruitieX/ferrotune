#!/usr/bin/env bash
# apt-get update + install on GitHub's Ubuntu runners. The preinstalled
# packages.microsoft.com source is unused here and intermittently answers
# 403, which makes apt-get update fail, so drop it first.
set -euo pipefail

sudo rm -f /etc/apt/sources.list.d/microsoft-prod.list /etc/apt/sources.list.d/microsoft-prod.sources
sudo apt-get update
sudo apt-get install -y "$@"
