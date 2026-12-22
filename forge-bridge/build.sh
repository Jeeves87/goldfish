#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (c) 2026 Kalev. Part of the Goldfish Forge bridge; see forge-bridge/LICENSE.
# Linux twin of build.ps1: compile the Goldfish <-> Forge bridge against an
# installed Forge's desktop jar.
#   ./build.sh [FORGE_DIR]      (default: ~/Forge)
# Output: build/atlis-forge-bridge-<timestamp>.jar
set -euo pipefail
FORGE="${1:-$HOME/Forge}"

# javac from JAVA_HOME, then PATH, then the usual JDK folders (newest first).
JAVAC=""
if [[ -n "${JAVA_HOME:-}" && -x "$JAVA_HOME/bin/javac" ]]; then JAVAC="$JAVA_HOME/bin/javac"
elif command -v javac >/dev/null 2>&1; then JAVAC="$(command -v javac)"
else
  for d in $(ls -d /usr/lib/jvm/* "$HOME"/.jdks/* "$HOME"/.sdkman/candidates/java/* "$HOME"/jdk* 2>/dev/null | sort -rV); do
    if [[ -x "$d/bin/javac" ]]; then JAVAC="$d/bin/javac"; break; fi
  done
fi
[[ -n "$JAVAC" ]] || { echo "No JDK found (install a JDK 17+, e.g. Temurin, into ~/jdk-17 or set JAVA_HOME)." >&2; exit 1; }
BIN="$(dirname "$JAVAC")"

JAR="$(ls "$FORGE"/forge-gui-desktop-*-jar-with-dependencies.jar 2>/dev/null | head -n1 || true)"
[[ -n "$JAR" ]] || { echo "No forge-gui-desktop jar in $FORGE." >&2; exit 1; }

cd "$(dirname "$0")"
rm -rf build/classes
mkdir -p build/classes
find src -name '*.java' > build/sources.txt
"$BIN/javac" -encoding UTF-8 -Xlint:-options --release 17 -cp "$JAR" -d build/classes @build/sources.txt
# Record which Forge this was compiled against (see build.ps1).
basename "$JAR" | sed -E 's/^forge-gui-desktop-([0-9.]+[0-9]).*/\1/' | tr -d '\n' > build/classes/atlis/bridge/forge-version.txt
NAME="atlis-forge-bridge-$(date +%Y%m%d%H%M%S).jar"
"$BIN/jar" --create --file "build/$NAME" -C build/classes .
# Linux lets a running game keep its (deleted) jar open, so old builds can always go.
find build -maxdepth 1 -name 'atlis-forge-bridge*.jar' ! -name "$NAME" -delete
rm -f build/sources.txt
node ../scripts/ensure-bridge.mjs --record
echo "Built build/$NAME against $(basename "$JAR")"
