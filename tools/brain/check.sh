#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
python3 -I -m unittest discover -s . -p 'test_*.py'
bash ../GramTV/check.sh
