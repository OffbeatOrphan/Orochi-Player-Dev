#!/usr/bin/env bash
# Every test of GramTV. GitHub runs it (tools/brain/check.sh). It needs Node 24, and Java 21 with the Android SDK for the TV app.
set -euo pipefail
cd "$(dirname "$0")"
if [ -d server/test ]; then
  node --version
  (cd server && node --test --test-timeout=60000 'test/**/*.test.ts')
fi
if [ -f tv/gradlew ]; then
  (cd tv && . ./env.sh && ./gradlew --no-daemon --console=plain testDebugUnitTest lintRelease assembleRelease)
fi
