# When new versions go on your devices

Claude builds a new version of one of your apps; when does it go on your iPhone or iPad? You choose, in **Settings >
General > New versions**:

- **Right away** (the default): as soon as it is ready.
- **Show me a button**: the Work tab shows a number, and a line under the stories says "2 new versions ready". Tap it
  for the list, by device, with **Install** and **Install all**.
- **Only when I say so**: the same list with no number and in quiet colours. It waits until you tell Claude in
  the chat, or tap Install.

**Pause installs** holds everything for an hour or until the next morning. The pause ends by itself, and what only the
pause held then goes on. **More** sets something else for one app on one device; an app shows there once its install
script has asked. A choice is for the next versions: what already waits for a tap keeps waiting for it. It is kept on the
bridge, so it is the same on every device.

## For an install script

Ask right before the install, and say when it is done:

```sh
node <roundhouse>/tools/bridge.mjs --install-ask "Notes" --device "Kitchen iPad" --version "1.4 (212)" || exit $?
# ... the install ...
node <roundhouse>/tools/bridge.mjs --install-done "Notes" --device "Kitchen iPad" --version "1.4 (212)"
```

`app/tools/install-ask.sh` is a small piece of shell that does both: copy it beside your script; its first lines say how to
use it. It finds Roundhouse in `ROUNDHOUSE_DIR`, beside the script's repo or in `~/src/roundhouse`, and lets the install go
ahead when there is none.

- `--install-ask` prints one line and exits 0 for `go`, 75 for `wait` (what waits is now on the list), 2 when the app,
  device or version is missing. A bridge that is down, or too old to know the command, answers `go`.
- Always use the same names for the app and the device: they are what the list and the exceptions show. A newer version
  of the same app for the same device takes the older one's place on the list.
- `--install-done` takes it off the list. Leave it out when the install failed: ten minutes after a tap on Install its
  button comes back.
- A tap on Install answers `go` for an hour, for that app on that device, even during a pause.

## For Claude

- `INSTALL NOW: Notes 1.4 (212) on Kitchen iPad. ...` is a watcher line from the bridge: the user tapped Install, or a
  pause ended. Run the install script of each one it names. Nothing to `--done` or `--read`.
- The user says it in the chat ("install it", "put them all on"): `--install-go ["Notes"] [--device "Kitchen iPad"]`, then
  run the scripts. With no name it is everything that waits. `--installs` shows the choice and the list.
- The choice itself is the user's own tap, never the CLI's. A hold asked for in the chat can be written as a file in the
  bridge's state folder, `install-hold`, one line: `until=<ISO time or never> reason=<words>`. It counts as a pause; the
  board shows it, and **End the pause** there removes it.

The bridge keeps `installs.json` in its state folder (`bridge/installs.mjs`); the words are the board's
(`board/src/Component/Installs.purs`).
