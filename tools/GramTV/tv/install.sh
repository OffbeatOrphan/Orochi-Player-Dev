#!/usr/bin/env bash
# Builds the TV app and puts it on the TV over Wi-Fi. README.md has the one-time preparations.
# Everything about this home comes from ~/.config/gramtv, never from this repo:
#   tv.conf          server=http://<the server>:1350, tv=<the TV's address>:5555, serial=<the TV's serial>
#   signing.p12      the app's key, and signing.password. Made on first use. A copy belongs on every computer that installs:
#                    Android takes an update only with the key of the app that is there.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")"
HOME_FILES="${GRAMTV_CONFIG:-$HOME/.config/gramtv}"
CONF="$HOME_FILES/tv.conf"
KEY="$HOME_FILES/signing.p12"

stop() { echo "$*" >&2; exit 1; }
conf() { sed -n "s/^$1=//p" "$CONF" | tail -1; }

[ -f "$CONF" ] || stop "Write $CONF first, with three lines: server=http://<the server>:1350, tv=<the TV's address>:5555 and serial=<the TV's serial>."
SERVER="$(conf server)" TV="$(conf tv)" SERIAL="$(conf serial)"
[ -n "$SERVER" ] && [ -n "$TV" ] && [ -n "$SERIAL" ] || stop "In $CONF, server=, tv= and serial= all need something behind them."
[[ "$SERVER" =~ ^https?://[A-Za-z0-9.:-]+$ ]] || stop "server= in $CONF has to look like http://192.0.2.1:1350, with nothing after it."

# shellcheck source=env.sh
. ./env.sh
ADB="$ANDROID_HOME/platform-tools/adb"
[ -x "$ADB" ] || ADB="$(command -v adb)" || stop 'There is no adb here. README.md says how to get it.'

if [ ! -f "$KEY" ]; then
  echo "Making the app's key: $KEY"
  (umask 077 && head -c 24 /dev/urandom | base64 | tr -d '+/=\n' > "$HOME_FILES/signing.password")
  KEY_PASSWORD="$(cat "$HOME_FILES/signing.password")" "$JAVA_HOME/bin/keytool" -genkeypair -keystore "$KEY" -storetype PKCS12 \
    -storepass:env KEY_PASSWORD -alias gramtv -keyalg RSA -keysize 3072 -validity 20000 -dname 'CN=GramTV' 2>/dev/null
  chmod 600 "$KEY"
fi

echo 'Building...'
VERSION="$(date +%Y-%m-%d) $(git rev-parse --short HEAD 2>/dev/null || echo unknown)"
GRAMTV_SERVER="$SERVER" GRAMTV_VERSION="$VERSION" GRAMTV_KEY_FILE="$KEY" GRAMTV_KEY_PASSWORD="$(cat "$HOME_FILES/signing.password")" \
  ./gradlew --console=plain -q assembleRelease
APK=build/outputs/apk/release/gramtv-release.apk

echo 'Looking for the TV...'
"$ADB" connect "$TV" > /dev/null
on_tv() { "$ADB" -s "$TV" "$@" < /dev/null; }
FOUND="$(on_tv shell getprop ro.serialno 2>&1 | tr -d '\r')" ||
  stop "No TV answers at that address. Is it on, with ADB debugging allowed for this computer? It said: $FOUND"
[ "$FOUND" = "$SERIAL" ] || stop 'Another device answers at that address: its serial is not the one in tv.conf. Nothing was done to it.'

echo 'Installing...'
SAID="$(on_tv install -r "$APK" 2>&1)" || {
  [[ "$SAID" == *UPDATE_INCOMPATIBLE* ]] && stop "The app on the TV was signed with another key. Copy signing.p12 and signing.password from the computer that installed it into $HOME_FILES."
  stop "The TV did not take it: $SAID"
}
# Compiled in full now, not little by little while somebody watches: it starts faster.
on_tv shell cmd package compile -m speed -f gramtv.tv > /dev/null
# No "app has stopped" window, whatever stops. To undo: settings delete global hide_error_dialogs
on_tv shell settings put global hide_error_dialogs 1
on_tv shell am start -n gramtv.tv/.MainActivity > /dev/null
echo "GramTV $VERSION is on the TV and runs."
