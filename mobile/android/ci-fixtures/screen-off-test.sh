#!/usr/bin/env bash
# Run by .github/workflows/build-android.yml's screen-off-emulator-test
# job, inside reactivecircus/android-emulator-runner's `script:` step, as
# a single line ("bash .../screen-off-test.sh <apk-path>"). That step
# runs each line of an inline script as its OWN separate shell
# invocation rather than one continuous script, which breaks multi-line
# constructs (backslash continuations, if/then/fi, early "exit 0" to skip
# the rest) -- so the actual test logic lives here instead, as one real
# script.
set -euo pipefail

APK_PATH="$1"
FIXTURE_HOST="10.0.2.2:8123"
TAG="WuxiaExtract"

adb wait-for-device
adb shell 'while [[ -z $(getprop sys.boot_completed) ]]; do sleep 1; done'
adb install -r "$APK_PATH"

echo "::group::Cold-start share of chapter1 (autoplay)"
adb shell am start -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT "http://$FIXTURE_HOST/chapter1.html" -n com.supermidget.wuxiareader/.MainActivity
sleep 15
adb logcat -d -s "$TAG:*" || true
echo "::endgroup::"

adb logcat -c
echo "::group::Turning the screen off"
adb shell input keyevent 26
sleep 1
adb shell dumpsys power | grep -i mWakefulness || true
echo "::endgroup::"

echo "Waiting for chapter1's (short) TTS to finish and auto-advance to fetch chapter2, entirely with the screen off..."
sleep 25

adb logcat -d -s "$TAG:*" > screen_off_log.txt || true
echo "::group::Log captured while the screen was off"
cat screen_off_log.txt
echo "::endgroup::"

adb shell input keyevent 26
sleep 1

if grep -q "LOAD_OK http://$FIXTURE_HOST/chapter2.html" screen_off_log.txt; then
  echo "PASS: chapter2 was fetched and extracted while the screen was off."
  exit 0
fi

echo "chapter2 was NOT fetched while the screen was off. Checking whether it loads now that the screen is back on, to tell a screen-off-specific failure apart from TTS/auto-advance not working on this emulator at all..."
sleep 15
adb logcat -d -s "$TAG:*" > screen_on_log.txt || true
echo "::group::Log captured after turning the screen back on"
cat screen_on_log.txt
echo "::endgroup::"

if grep -q "LOAD_OK http://$FIXTURE_HOST/chapter2.html" screen_on_log.txt; then
  echo "FAIL: chapter2 only loaded after the screen came back on -- the screen-off case specifically is still broken."
else
  echo "FAIL (inconclusive): chapter2 never loaded even with the screen on -- check whether this emulator image's TTS engine is the issue rather than the screen-off fix itself."
fi
exit 1
