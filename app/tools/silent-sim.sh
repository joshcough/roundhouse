# Sourced by tools/unittest.sh and tools/uitest.sh once the simulator $SIM has booted (to-do #845): no simulator makes
# sound on a Mac someone works at. Sets the simulator's own volume to 0 and stops the script when that does not take
# (the simulator is then shut down); sets SILENT to the prefix that keeps every booted simulator at volume 0 for the
# length of the test command. See ../../tools/sim-silent.sh for how and why.
# On a CI runner (CI set) nobody hears it and its Xcode may differ: nothing is done there.
SILENT=()
if [ -z "${CI:-}" ]; then
  _silent="$(cd ../.. && pwd)/tools/sim-silent.sh"
  "$_silent" now "$SIM" || { echo "the simulator is not silent: no test run (tools/sim-silent.sh)" >&2; exit 1; }
  SILENT=("$_silent" run --)
  unset _silent
fi
