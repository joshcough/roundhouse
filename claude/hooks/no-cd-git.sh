#!/bin/bash
# PreToolUse Bash hook. Refuses (exit 2) `cd <dir> && git ...` (or `cd <dir>; git ...`): it prompts. Use `git -C <abs path> ...`.
# Quoted text, comments and quoted here-documents are ignored. The refusal shows the git -C form when the dir is a
# plain absolute path. The logic is in git-guard.mjs, next to this file; needs node.
exec node "$(dirname "$0")/git-guard.mjs" cd
