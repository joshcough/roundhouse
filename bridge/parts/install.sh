#!/bin/zsh
# bridge/parts/install.sh — the note model's installer under its old path: Write part is an add-on now
# (bridge/addons/write-part/, docs/add-ons.md) and its installer moved with it. Same flags.
exec "$(cd "$(dirname "$0")" && pwd)/../addons/write-part/install.sh" "$@"
