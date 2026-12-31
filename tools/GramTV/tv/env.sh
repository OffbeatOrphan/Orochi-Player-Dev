# Finds Java 21 and Android's build tools, on the Dell, the ThinkPad and GitHub. For check.sh and install.sh: . env.sh
for JAVA_HOME in "${JAVA_HOME_21_X64:-}" "$HOME/.local/opt/jdk-21" /usr/lib/jvm/java-21-openjdk-amd64 ''; do
  [ -n "$JAVA_HOME" ] && [ -x "$JAVA_HOME/bin/javac" ] && break
done
[ -n "$JAVA_HOME" ] || { echo 'There is no Java 21 here (a JDK, with javac).' >&2; exit 1; }

for ANDROID_HOME in "${ANDROID_HOME:-}" "$HOME/gramtv-build/sdk" "$HOME/Android/Sdk" ''; do
  [ -n "$ANDROID_HOME" ] && [ -d "$ANDROID_HOME/licenses" ] && break
done
[ -n "$ANDROID_HOME" ] || { echo 'There are no Android build tools here. README.md says how to get them.' >&2; exit 1; }

export JAVA_HOME ANDROID_HOME
unset ANDROID_SDK_ROOT
