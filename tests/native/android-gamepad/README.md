# Android controller mapping

With a booted API 36 emulator, the release Kotlin classes, Android SDK build-tools 37.0.0, and a Kotlin standard library JAR from the release build's dependencies:

```sh
(cd android && ./gradlew :hypergolic-napplet-host:compileReleaseKotlin)
python3 tests/native/android-gamepad/run.py --serial emulator-5554 --kotlin-stdlib /path/to/kotlin-stdlib.jar
```

The probe registers a USB gamepad with Android's uinput service and obtains its actual InputDevice. It feeds Android key and motion objects directly to the compiled release mapper. It checks standard slots for Start and Select, digital plus fractional analog trigger reports, the D-pad, stick, idle snapshot and reset. Closing the fixture unregisters the controller and removes the temporary DEX. Physical controller and Activity input dispatch have separate acceptance tests.
