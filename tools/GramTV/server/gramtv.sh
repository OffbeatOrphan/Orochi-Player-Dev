#!/usr/bin/env bash
# GramTV's schedule server on the home server, as a service of the user who runs this.
#
#   gramtv.sh install   set it up: it starts now, and with the computer from then on
#   gramtv.sh start | stop | restart
#   gramtv.sh status    how it does
#   gramtv.sh log       its last lines, and new ones as they come (Ctrl+C ends that)
#   gramtv.sh update    get the newest version and restart
#
# GRAMTV_PORT and GRAMTV_STATE count at `install`. GRAMTV_TRY=1 before any of these is a second service beside the real
# one, for a try: port 1942, a state folder of its own in XDG_RUNTIME_DIR, and gone when the computer restarts.
set -euo pipefail

say_and_stop() {
  echo "$1" >&2
  exit 1
}

HERE="$(cd "$(dirname "$0")" && pwd)"
NAME=gramtv
UNITS="$HOME/.config/systemd/user"
PORT="${GRAMTV_PORT:-1941}"
STATE="${GRAMTV_STATE:-$HOME/.local/state/gramtv}"
SCOPE=()
if [ -n "${GRAMTV_TRY:-}" ]; then
  [ -n "${XDG_RUNTIME_DIR:-}" ] || say_and_stop 'XDG_RUNTIME_DIR is not set.'
  NAME=gramtv-try
  UNITS="$XDG_RUNTIME_DIR/systemd/user"
  PORT="${GRAMTV_PORT:-1942}"
  STATE="${GRAMTV_STATE:-$XDG_RUNTIME_DIR/gramtv-try}"
  SCOPE=(--runtime)
fi
UNIT="$UNITS/$NAME.service"

installed() {
  [ -f "$UNIT" ] || say_and_stop "$NAME is not set up here yet: gramtv.sh install"
}

# The service's own port, which can be another one than now's settings say.
wait_until_it_answers() {
  local port
  port="$(sed -n 's/^Environment="GRAMTV_PORT=\(.*\)"$/\1/p' "$UNIT")"
  [[ "$port" =~ ^[1-9][0-9]{0,4}$ ]] && (( port <= 65535 )) || say_and_stop "$NAME has an unreadable port in $UNIT."
  for _ in $(seq 40); do
    if systemctl --user is-active --quiet "$NAME" && curl -fso /dev/null --max-time 2 "http://127.0.0.1:$port/api/settings"; then
      echo "$NAME is on: http://gramtv.local:$port"
      return
    fi
    sleep 0.25
  done
  journalctl --user -u "$NAME" -n 20 --no-pager >&2 || true
  say_and_stop "$NAME did not start. Its last lines are above."
}

case "${1:-}" in
  install)
    NODE="$(command -v node || true)"
    [ -n "$NODE" ] || NODE=/usr/local/bin/node
    [ -x "$NODE" ] || say_and_stop 'Node is missing. GramTV needs Node 24 or newer.'
    "$NODE" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)' ||
      say_and_stop "GramTV needs Node 24 or newer. This is $("$NODE" --version)."
    [[ "$PORT" =~ ^[1-9][0-9]{0,4}$ ]] && (( PORT <= 65535 )) || say_and_stop 'GRAMTV_PORT is a number from 1 to 65535.'
    [[ "$STATE" == /* ]] || say_and_stop 'GRAMTV_STATE is a whole path, from / on.'
    # These would mean something else in the service's file (or start a new line in it).
    [[ "$NODE$HERE$STATE" != *[\"\'\\%\$[:cntrl:]]* ]] || say_and_stop 'A folder with control characters or one of these does not work: " '\'' \ % $'
    mkdir -p "$UNITS"
    cat > "$UNIT" <<UNIT
[Unit]
Description=GramTVServer schedule server

[Service]
ExecStart="$NODE" "$HERE/main.ts"
Environment="GRAMTV_PORT=$PORT"
Environment="GRAMTV_STATE=$STATE"
Restart=always
RestartSec=3
NoNewPrivileges=yes
UMask=0077

[Install]
WantedBy=default.target
UNIT
    systemctl --user daemon-reload
    systemctl --user enable --quiet "${SCOPE[@]}" "$NAME"
    systemctl --user restart "$NAME"
    wait_until_it_answers
    # Without this, a user's services start when that user signs in, not with the computer.
    if [ "$(loginctl show-user "$USER" --property=Linger --value)" != yes ]; then
      loginctl enable-linger "$USER" ||
        say_and_stop "It runs, but does not start with the computer yet. For that: sudo loginctl enable-linger $USER"
    fi
    ;;
  start | restart)
    installed
    systemctl --user "$1" "$NAME"
    wait_until_it_answers
    ;;
  stop)
    installed
    systemctl --user stop "$NAME"
    echo "$NAME is off. It starts again with the computer, or with: gramtv.sh start"
    ;;
  status)
    installed
    systemctl --user status "$NAME" --no-pager --lines 5
    ;;
  log)
    installed
    journalctl --user -u "$NAME" -n 50 -f
    ;;
  update)
    installed
    git -C "$HERE" pull --ff-only
    systemctl --user restart "$NAME"
    wait_until_it_answers
    ;;
  *)
    say_and_stop 'gramtv.sh install | start | stop | restart | status | log | update'
    ;;
esac
