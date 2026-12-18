#!/usr/bin/env bash
# Run with Ferrotune already in the state to sample. No trace is saved.
set -euo pipefail

seconds=${1:-5}
if [[ ! "$seconds" =~ ^[1-9][0-9]*$ ]] || (( seconds > 60 )); then
  echo "Usage: $0 [seconds from 1 to 60]" >&2
  exit 2
fi
package=org.fruitiex.ferrotune
app_pid() {
  adb shell pidof "$package" | tr -d '\r'
}
pid=$(app_pid) || { echo "Start Ferrotune first" >&2; exit 1; }
[[ "$pid" =~ ^[0-9]+$ ]] || { echo "Expected one app process" >&2; exit 1; }

# The Linux thread ID of the main looper is the process ID. Count successful
# wakeups only. sched_waking would count the same operation again.
count=$(adb exec-out atrace -t "$seconds" -b 16384 sched | awk -v target="$pid" '
  /entries-in-buffer\/entries-written:/ {
    split($3, sizes, "/")
    if (sizes[1] + 0 < sizes[2] + 0) lost = 1
  }
  /LOST [0-9]+ EVENTS/ { lost = 1 }
  /: sched_wakeup:/ {
    events++
    if ($0 ~ (" pid=" target " ")) matched++
  }
  END {
    if (lost || !events) {
      print "Incomplete scheduler trace. Check atrace support or shorten the sample." > "/dev/stderr"
      exit 1
    }
    print matched + 0
  }
')
[[ "$(app_pid)" == "$pid" ]] || { echo "App restarted during sample" >&2; exit 1; }
printf 'main_thread_wakeups=%d seconds=%d\n' "$count" "$seconds"
