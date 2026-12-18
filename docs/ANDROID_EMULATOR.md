# Android Emulator and Device Diagnostics

Testing and log-collection helpers for the native Android client (`android/`).
Run Android tooling inside the Android nix shell, and confirm ADB sees the
emulator or device:

```bash
nix develop .#android
adb devices
```

## Native Android regression checks

Run these inside `nix develop .#android` with an emulator running:

```bash
moon run android:test-cast
moon run android:test-gestures
moon run android:test-release-contracts
```

`test-cast` opens the Cast chooser from the real native activity with its
application theme in both light and dark mode, catching activity-host and
AppCompat theme failures.

`test-gestures` installs a separate Compose test APK and verifies that queue
handle dragging moves the song without opening its context menu, while a
long press on the song content still opens the menu, and that song and queue
rows play only from the cover column or a double tap (a single tap elsewhere
only shows the play hint). It also verifies the
animated insertion preview before the move is committed. The fixture uses
fake song data. It also taps the feedback button and checks that the screen
capture finishes and opens the report form. All three tasks select an emulator and reject a physical-device
serial. Set `ANDROID_SERIAL` to choose among emulators.

`test-release-contracts` builds the minified native APK and loads it on the
emulator without installing it. It checks the queue move method's suspend
response type and runtime serializer. It honors `ANDROID_SERIAL`.

## Preferred incident log collection: remote pull

Pull the native app's logs through the server instead of adb; this works
while the phone is idle, in a pocket, or away from home (as long as it can
reach the server):

```bash
FERROTUNE_USERNAME=... FERROTUNE_PASSWORD=... \
  node scripts/pull-phone-diagnostics.mjs --max-bytes 2000000
```

`POST /api/sessions/{id}/diagnostics` asks the app over its session stream
when that is open, and by push (FCM) when it isn't, or when the stream stays
silent for 8 s, since a stream can look open after its connection died. The
app uploads a gzipped bundle: the logger manifest, `device-state.json`
(battery, Doze, power saver, standby bucket, background restriction, network,
recent process exit reasons) and the newest `maxBytes` of JSONL log lines
(default: all of them, up to 12 MiB). The server waits `waitSecs` (default
45) for the upload; if it hasn't arrived, it answers `202` with
`status: "pending"`, and the upload stays fetchable for an hour with
`GET /api/sessions/{id}/diagnostics/{requestId}` (the script's
`--request-id`). With one Android app the client id is found automatically.

A `409` means the app has neither an open stream nor a push registration (a
build without `google-services.json`, or a server without
`FERROTUNE_FCM_SERVICE_ACCOUNT`); use adb then. Logs never leave the server
unless pulled, and the bundle is sanitized on the device.

## Pulling Android Diagnostics Over ADB

The native app's audio diagnostics are written to app-specific external storage so they can be collected later over USB without opening an in-app diagnostics screen. The default app id is `org.fruitiex.ferrotune`, and the primary device path is:

```text
/sdcard/Android/data/org.fruitiex.ferrotune/files/diagnostics/native-audio/
```

From the repository root, collect a bundle with:

```bash
bash scripts/pull-android-diagnostics.sh
```

The script writes a timestamped directory under `test-results/android-diagnostics/` containing the native JSONL diagnostics, device/package metadata, and a fresh logcat tail for the native audio tags. Set `ANDROID_SERIAL` when more than one emulator or phone is attached.

Run this inside the Android nix shell if `adb` is not on your normal `PATH`:

```bash
nix --extra-experimental-features 'nix-command flakes' develop .#android
bash scripts/pull-android-diagnostics.sh
```

If the external app-specific directory is unavailable, the script tries a `run-as org.fruitiex.ferrotune` fallback for debuggable builds. That fallback is not expected to work for non-debuggable installs.

## Device selection

- Use `ANDROID_SERIAL` to target a specific emulator/device when multiple are attached.

## Playback wakeup benchmarks

Run the deterministic workload from the Android Nix shell in `android/`.

```bash
./gradlew :core:media:testDebugUnitTest --tests '*PlaybackWakeupBenchmarkTest'
```

The virtual clock exercises an hour of playback, eight hours after pause,
reentrant cancellation, and a burst of seeks on a stalled connection. It counts
scheduled callbacks and queued reports. The keep-alive estimate uses the
requested SSE interval for a quiet connection after the idle grace period.

For a device sample, launch the app and select the target with `ANDROID_SERIAL`.
Run the following command separately during steady playback and after pausing,
turning off the screen and letting the app settle. Keep the device, build,
network and sample length the same across runs. Repeat each sample.

```bash
scripts/benchmark-wakeups.sh 5
```

This streams an Android scheduler trace and counts successful wakeups of the
app main thread, including UI work. It requires `atrace sched` support and
exclusive use of tracing during the sample. Shorten the sample if the buffer
overflows. The count excludes worker threads and does not measure deep sleep
exits, power use or radio activity.
