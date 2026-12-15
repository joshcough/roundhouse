#!/bin/bash
# bridge/transcribe/install.sh — the dictation engine's installer under its old path: Dictation is an add-on now
# (bridge/addons/dictation/, docs/add-ons.md) and its installer moved with it. Same flags.
exec "$(cd "$(dirname "$0")" && pwd)/../addons/dictation/install.sh" "$@"
