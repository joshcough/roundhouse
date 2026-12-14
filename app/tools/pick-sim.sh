# Sourced by tools/unittest.sh and tools/uitest.sh: sets SIM to a simulator udid and says which one (to-do #317: a
# hard-coded "iPhone 17 Pro" missing on a Mac made both scripts exit with no word).
#   SIM=<udid> already set: kept.   Otherwise: a booted iPhone, else the first available iPhone.
if [ -z "${SIM:-}" ]; then
  _sims="$(xcrun simctl list devices available)"
  _line="$(grep -E '^ +iPhone .*\(Booted\)' <<<"$_sims" | head -1 || true)"
  [ -n "$_line" ] || _line="$(grep -E '^ +iPhone ' <<<"$_sims" | head -1 || true)"
  SIM="$(grep -oE '[0-9A-F-]{36}' <<<"$_line" | head -1 || true)"
  if [ -z "$SIM" ]; then
    echo "no available iPhone simulator (xcrun simctl list devices available); install one in Xcode or pass SIM=<udid>" >&2
    exit 1
  fi
  echo "simulator: $(sed -E 's/^ +//; s/ +$//' <<<"$_line") (SIM=<udid> picks another)" >&2
  unset _sims _line
else
  echo "simulator: SIM=$SIM" >&2
fi
