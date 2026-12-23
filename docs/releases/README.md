# Release records

Each release from the next one on has one file here, `v<version>.json`. It names the exact signed APK
by its SHA-256 and gives a result for each of ten journeys. The steps are in
[Android release candidates](../android-release.md#candidate-process). There are no
records for releases up to 0.7.1, because no results were kept for them.

A journey is `passed`, `failed` or `not-run`. A passed or failed journey needs the
device model, OS version and date. A failed journey also needs a note. Do not
include serial numbers, account names, keys or personal paths.
