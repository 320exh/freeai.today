#!/usr/bin/env bash
set -u

DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
TRIAL_UNIT="freeai-freshness-trial-20261210-0331.service"
COLLECTOR_UNIT="freeai-collect.service"
COLLECTOR_TIMER="freeai.timer"
TSX="/opt/freeai/node_modules/.bin/tsx"
RUNNER="$DIR/run-collector-freshness-check.ts"

skip() {
  printf '%s\n' "Freshness check skipped: $1."
  exit 0
}

if /usr/bin/systemctl is-active --quiet "$TRIAL_UNIT"; then
  skip "the log-only trial is still active"
fi

exec 9>/run/lock/freeai-freshness-check.lock
if ! /usr/bin/flock -n 9; then
  skip "another permanent checker run holds the lock"
fi

collector_inactive() {
  local state
  state="$(/usr/bin/systemctl is-active "$COLLECTOR_UNIT" 2>/dev/null || true)"
  [[ "$state" == "inactive" ]]
}

if ! collector_inactive; then
  skip "the collector service is not inactive"
fi

next_trigger="$(/usr/bin/systemctl show "$COLLECTOR_TIMER" \
  --property=NextElapseUSecRealtime --value 2>/dev/null || true)"
if [[ -z "$next_trigger" ]]; then
  skip "the next collector trigger is unavailable"
fi
next_epoch="$(/usr/bin/date -u -d "$next_trigger" +%s 2>/dev/null || true)"
if [[ ! "$next_epoch" =~ ^[0-9]+$ ]]; then
  skip "the next collector trigger could not be parsed"
fi
now_epoch="$(/usr/bin/date -u +%s)"
seconds_to_collector=$((next_epoch - now_epoch))
if (( seconds_to_collector >= 0 && seconds_to_collector <= 90 )); then
  skip "the collector timer is due within 90 seconds"
fi

if ! collector_inactive; then
  skip "the collector service became active before the read"
fi

exec /usr/bin/timeout --signal=TERM --kill-after=5s 60s \
  "$TSX" "$RUNNER"
