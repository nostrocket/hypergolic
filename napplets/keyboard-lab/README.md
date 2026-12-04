# Keyboard Lab

Open **Settings → Open Keyboard Lab** in a development build and connect a hardware keyboard. Choose **Register K**. Focus **Show action counts** and press K. The shortcut count increases. Press Enter on the same link to increase its activation count. Tab into **Text entry** and type K. The field displays the character and the counters retain their values. Choose **Unregister K**, return focus to the link and press K again to confirm the binding has ended.

The Lab requests only NAP-KEYS. It registers and observes its binding through the guest's public `keys` API. The link records browser click activation locally. The two counters reset when the Lab reopens.

Build with `node build.mjs`. Use `node build.mjs --stage-reviewed` to copy the unsigned fixture and manifest into the runtime after review. The build uses Node's standard library.
