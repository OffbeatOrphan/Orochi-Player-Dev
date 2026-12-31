#!/usr/bin/env bash
# Builds the TV app and puts it on the TV over Wi-Fi. README.md has the one-time preparations.
#   install.sh               installs it, or a new version of it
#   install.sh --home        and makes it the TV's home screen: what the TV shows when it starts, and for the Home button
#   install.sh --undo-home   installs nothing, and gives the home screen back to the app that had it before
# Everything about this home comes from ~/.config/gramtv, never from this repo:
#   tv.conf          server=http://<the server>:1941, tv=<the TV's address>:5555, serial=<the TV's serial>
#   home-before      written by --home: the home screens the TV had before, the first one first
#   signing.p12      the app's key, and signing.password. Made on first use. A copy belongs on every computer that installs:
#                    Android takes an update only with the key of the app that is there.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
HOME_FILES="${GRAMTV_CONFIG:-$HOME/.config/gramtv}"
CONF="$HOME_FILES/tv.conf"
KEY="$HOME_FILES/signing.p12"
BEFORE="$HOME_FILES/home-before"
WANTED="${1:-}"

stop() { echo "$*" >&2; exit 1; }
conf() { sed -n "s/^$1=//p" "$CONF" | tr -d '\r' | tail -1; }
valid_component() { [[ "$1" =~ ^[A-Za-z0-9._-]+/[A-Za-z0-9._\$-]+$ ]]; }

[ $# -le 1 ] && [[ "$WANTED" =~ ^(--home|--undo-home)?$ ]] || stop 'Use install.sh alone, with --home, or with --undo-home.'
[ -f "$CONF" ] || stop "Write $CONF first, with three lines: server=http://<the server>:1941, tv=<the TV's address>:5555 and serial=<the TV's serial>."
SERVER="$(conf server)" TV="$(conf tv)" SERIAL="$(conf serial)"
[ -n "$SERVER" ] && [ -n "$TV" ] && [ -n "$SERIAL" ] || stop "In $CONF, server=, tv= and serial= all need something behind them."
[[ "$SERVER" =~ ^https?://[A-Za-z0-9.:-]+$ ]] || stop "server= in $CONF has to look like http://192.0.2.1:1941, with nothing after it."
[[ "$TV" =~ ^[A-Za-z0-9][A-Za-z0-9.:_-]*$ ]] || stop "tv= in $CONF has to be an address or device name, with no spaces."
[[ "$SERIAL" =~ ^[A-Za-z0-9._-]+$ ]] || stop "serial= in $CONF has to be a plain device serial."

# shellcheck source=env.sh
. ./env.sh
ADB="$ANDROID_HOME/platform-tools/adb"
[ -x "$ADB" ] || ADB="$(command -v adb)" || stop 'There is no adb here. README.md says how to get it.'

on_tv() { "$ADB" -s "$TV" "$@" < /dev/null; }

find_tv() {
  echo 'Looking for the TV...'
  "$ADB" connect "$TV" > /dev/null
  FOUND="$(on_tv shell getprop ro.serialno 2>&1 | tr -d '\r')" ||
    stop "No TV answers at that address. Is it on, with ADB debugging allowed for this computer? It said: $FOUND"
  [ "$FOUND" = "$SERIAL" ] || stop 'Another device answers at that address: its serial is not the one in tv.conf. Nothing was done to it.'
}

# The app that opens for the Home button, as <package>/<screen>.
home_now() { on_tv shell cmd package resolve-activity --brief -a android.intent.action.MAIN -c android.intent.category.HOME | tr -d '\r' | tail -1; }

note_before() {
  valid_component "$1" || stop "Unexpected home screen name from the TV: $1"
  grep -qxF -- "$1" "$BEFORE" 2> /dev/null || printf '%s\n' "$1" >> "$BEFORE"
}

make_home() {
  local now
  now="$(home_now)"
  if [[ "$now" == gramtv.tv/* ]]; then echo "GramTV is the TV's home screen already."; return; fi
  valid_component "$now" || stop "The TV did not name a valid home screen: $now"
  echo "The TV's home screen was: $now"
  note_before "$now"
  on_tv shell cmd package set-home-activity gramtv.tv/.MainActivity > /dev/null
  # Android says "Success" even when it goes on opening the TV's own home screen, which outranks every app that was installed later. Then
  # only switching that one off helps.
  for _ in 1 2 3 4; do
    now="$(home_now)"
    if [[ "$now" == gramtv.tv/* ]]; then echo 'Now it is GramTV. To go back: install.sh --undo-home'; return; fi
    # Android itself, asking which one to take, and the settings are no home screens.
    valid_component "$now" && [[ "$now" != android/* && "$now" != *.settings/* ]] || break
    echo "It outranks GramTV, so it is switched off: ${now%%/*}"
    note_before "$now"
    on_tv shell pm disable-user --user 0 "${now%%/*}" > /dev/null || true
  done
  stop "GramTV did not become the home screen. To go back: install.sh --undo-home. The home screen is now: $now"
}

undo_home() {
  local first="" app now
  [ -s "$BEFORE" ] || stop "This computer does not know what was the home screen before: there is no $BEFORE. Nothing was done."
  while IFS= read -r app || [ -n "$app" ]; do
    app="${app%$'\r'}"
    [ -z "$app" ] && continue
    valid_component "$app" || stop "Refusing unexpected line in $BEFORE: $app"
    [ -n "$first" ] || first="$app"
    on_tv shell pm enable --user 0 "${app%%/*}" > /dev/null
  done < "$BEFORE"
  [ -n "$first" ] || stop "There is no home screen name in $BEFORE. Nothing was done."
  on_tv shell cmd package set-home-activity "$first" > /dev/null
  on_tv shell settings delete global hide_error_dialogs > /dev/null
  on_tv shell appops set gramtv.tv SYSTEM_ALERT_WINDOW default > /dev/null
  now="$(home_now)"
  [ "$now" = "$first" ] || stop "The home screen should be $first again, but it is: $now"
  on_tv shell input keyevent KEYCODE_HOME
  echo "The TV's home screen is $now again. GramTV is still installed."
}

if [ "$WANTED" = --undo-home ]; then
  find_tv
  undo_home
  exit
fi

mkdir -p "$HOME_FILES"
chmod 700 "$HOME_FILES"
PASS="$HOME_FILES/signing.password"
if [ ! -f "$KEY" ]; then
  echo "Making the app's key: $KEY"
  (
    umask 077
    head -c 24 /dev/urandom | base64 | tr -d '+/=\n' > "$PASS"
    KEY_PASSWORD="$(cat "$PASS")" "$JAVA_HOME/bin/keytool" -genkeypair -keystore "$KEY" -storetype PKCS12 \
      -storepass:env KEY_PASSWORD -alias gramtv -keyalg RSA -keysize 3072 -validity 20000 -dname 'CN=GramTV' 2>/dev/null
  )
fi
[ -f "$PASS" ] || stop "Missing $PASS alongside $KEY."
chmod 600 "$KEY" "$PASS"

echo 'Building...'
VERSION="$(date +%Y-%m-%d) $(git rev-parse --short HEAD 2>/dev/null || echo unknown)"
GRAMTV_SERVER="$SERVER" GRAMTV_VERSION="$VERSION" GRAMTV_KEY_FILE="$KEY" GRAMTV_KEY_PASSWORD_FILE="$PASS" \
  ./gradlew --console=plain -q assembleRelease
APK=build/outputs/apk/release/gramtv-release.apk

find_tv

echo 'Installing...'
SAID="$(on_tv install -r "$APK" 2>&1)" || {
  [[ "$SAID" == *UPDATE_INCOMPATIBLE* ]] && stop "The app on the TV was signed with another key. Copy signing.p12 and signing.password from the computer that installed it into $HOME_FILES."
  stop "The TV did not take it: $SAID"
}
# Compiled in full now, not little by little while somebody watches: it starts faster.
on_tv shell cmd package compile -m speed -f gramtv.tv > /dev/null
# No "app has stopped" window, whatever stops. To undo: settings delete global hide_error_dialogs
on_tv shell settings put global hide_error_dialogs 1
# So that it may come back to the front when the TV is turned off while something else is open.
on_tv shell appops set gramtv.tv SYSTEM_ALERT_WINDOW allow
[ "$WANTED" = --home ] && make_home
# Opened as the Home button does it. In another way Android would keep it apart, and the Home button would open a second one.
on_tv shell am start -a android.intent.action.MAIN -c android.intent.category.HOME -p gramtv.tv > /dev/null 2>&1
echo "GramTV $VERSION is on the TV and runs."
