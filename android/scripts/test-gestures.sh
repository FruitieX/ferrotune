#!/usr/bin/env bash
set -euo pipefail
: "${ANDROID_HOME:?Run inside the Android nix shell}"
source scripts/test-emulator.sh
ANDROID_SERIAL="$test_serial" ./gradlew :core:designsystem:connectedDebugAndroidTest :feature:player:connectedDebugAndroidTest :feature:feedback:connectedDebugAndroidTest \
  -Pandroid.injected.device.serial="$test_serial"
