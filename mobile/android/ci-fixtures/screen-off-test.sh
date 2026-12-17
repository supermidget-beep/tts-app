#!/usr/bin/env bash
# Run by .github/workflows/build-android.yml's screen-off-emulator-test
# job, inside reactivecircus/android-emulator-runner's `script:` step, as
# a single line ("bash .../screen-off-test.sh <apk-path>"). That step
# runs each line of an inline script as its OWN separate shell
# invocation rather than one continuous script, which breaks multi-line
# constructs (backslash continuations, if/then/fi, early "exit 0" to skip
# the rest) -- so the actual test logic lives here instead, as one real
# script.
set -uo pipefail

APK_PATH="$1"
FIXTURE_HOST="10.0.2.2:8123"
TAG="WuxiaExtract"

# Polls `adb logcat -d` (not -g, since the buffer already holds everything
# logged since the last `adb logcat -c`) for $2 up to $1 seconds, 2s between
# tries. This emulator is slow (software-rendered, software-virtualized,
# a handful of vCPUs) and how slow varies run to run, so polling up to a
# generous ceiling is far more robust than a single fixed sleep -- it
# returns as soon as the pattern shows up instead of always waiting the
# full ceiling.
wait_for_log() {
  local timeout_s="$1" pattern="$2" waited=0
  while (( waited < timeout_s )); do
    if adb logcat -d -s "$TAG:*" 2>/dev/null | grep -q "$pattern"; then
      return 0
    fi
    sleep 2
    waited=$((waited + 2))
  done
  return 1
}

# Like wait_for_log, but also requires the match to appear *after* the
# SCREEN_OFF_MARKER line this script writes right before turning the
# screen off. A plain "did this show up somewhere in the buffer" check
# isn't actually proof of anything screen-off-specific: an earlier,
# too-short-lived version of this test used a tiny one-paragraph fixture
# chapter whose TTS finished and auto-advanced to chapter2 in about two
# seconds -- faster than the handful of seconds it takes this script to
# even confirm the screen is asleep -- so it "passed" without the
# screen-off path ever actually running. Requiring the match's log line
# to come strictly after the marker's rules that out regardless of how
# fast any given chapter's TTS turns out to be.
wait_for_log_after_marker() {
  local timeout_s="$1" pattern="$2" waited=0
  while (( waited < timeout_s )); do
    local log marker_line match_line
    log=$(adb logcat -d -s "$TAG:*" 2>/dev/null)
    marker_line=$(grep -n "SCREEN_OFF_MARKER" <<<"$log" | head -1 | cut -d: -f1)
    # The *last* occurrence, not the first: an earlier, too-fast chapter
    # could already match before the marker even exists, which would
    # make a first-occurrence check never see a later, genuinely
    # after-the-marker match at all (this bit the first version of this
    # check -- see wait_for_log's own comment above).
    match_line=$(grep -n "$pattern" <<<"$log" | tail -1 | cut -d: -f1)
    if [[ -n "$marker_line" && -n "$match_line" && "$match_line" -gt "$marker_line" ]]; then
      return 0
    fi
    sleep 2
    waited=$((waited + 2))
  done
  return 1
}

dump_diagnostics() {
  echo "::group::Diagnostics: is the app's process even alive, and did it crash?"
  adb shell pidof com.supermidget.wuxiareader || echo "(no matching process -- the app isn't running)"
  adb logcat -d 2>/dev/null | grep -iE "FATAL EXCEPTION|AndroidRuntime|Process com.supermidget.wuxiareader" | tail -60 || true
  echo "::endgroup::"
  echo "::group::Diagnostics: did the WebView/Capacitor bridge even start up?"
  adb logcat -d 2>/dev/null | grep -iE "capacitor|chromium|cr_|wuxiareader" | tail -150 || true
  echo "::endgroup::"
  echo "::group::Full $TAG log captured so far"
  adb logcat -d -s "$TAG:*" || true
  echo "::endgroup::"
}

adb wait-for-device
adb shell 'while [[ -z $(getprop sys.boot_completed) ]]; do sleep 1; done'
adb install -r "$APK_PATH"

echo "::group::Cold-start share of chapter1 (autoplay)"
adb shell am start -a android.intent.action.SEND -t text/plain --es android.intent.extra.TEXT "http://$FIXTURE_HOST/chapter1.html" -n com.supermidget.wuxiareader/.MainActivity
if wait_for_log 180 "LOAD_OK http://$FIXTURE_HOST/chapter1.html"; then
  echo "chapter1 extracted successfully; proceeding."
else
  echo "chapter1 never finished extracting within 180s even with the screen on -- this is a setup/environment problem (cold app start, network, or a crash), not something the screen-off fix could affect either way."
  dump_diagnostics
  exit 1
fi
echo "::endgroup::"

adb logcat -c
echo "::group::Turning the screen off"
adb shell log -t "$TAG" "SCREEN_OFF_MARKER"
adb shell input keyevent 26
sleep 1
adb shell dumpsys power | grep -i mWakefulness || true
echo "::endgroup::"

echo "Waiting (up to 150s) for chapter1's TTS to finish and natively auto-advance to chapter2, strictly after the screen was turned off..."
# Chapter2 is now prefetched well ahead of time (while chapter1 is still
# playing -- see NativeTtsPlugin.kt's prefetchNext()), so its own
# LOAD_OK/START_LOAD lines are expected to show up *before* the marker,
# not after -- that's the whole point of prefetching, not a bug. The
# thing that actually has to happen strictly after the marker is the
# chapter actually switching over, which is what AUTO_ADVANCED marks
# (logged by NativeTtsPlugin.kt's applyAdvance(), the same line whether
# the prefetch was ready in time or it had to fall back to a fresh
# fetch), so that's the line this checks now instead of LOAD_OK.
SCREEN_OFF_RESULT=1
if wait_for_log_after_marker 150 "AUTO_ADVANCED url=http://$FIXTURE_HOST/chapter2.html"; then
  SCREEN_OFF_RESULT=0
fi

adb logcat -d -s "$TAG:*" > screen_off_log.txt || true
echo "::group::Log captured while the screen was off"
cat screen_off_log.txt
echo "::endgroup::"

adb shell input keyevent 26
sleep 1

if [ "$SCREEN_OFF_RESULT" -eq 0 ]; then
  echo "PASS: auto-advanced to chapter2 while the screen was off."
  exit 0
fi

echo "Auto-advance to chapter2 did NOT happen while the screen was off. Checking whether it happens now that the screen is back on, to tell a screen-off-specific failure apart from auto-advance simply needing more time than this test gave it..."
if wait_for_log 90 "AUTO_ADVANCED url=http://$FIXTURE_HOST/chapter2.html"; then
  echo "FAIL: chapter2 only loaded after the screen came back on -- the screen-off case specifically is still broken."
  dump_diagnostics
else
  echo "FAIL (inconclusive): auto-advance to chapter2 never happened even with the screen on. Either TTS never completed on this emulator (check the diagnostics below for whether it's even running), or it just needs more time than this test allows for."
  dump_diagnostics
fi
exit 1
