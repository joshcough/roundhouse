#!/bin/bash
# PreToolUse Bash hook. Refuses (exit 2) a git command whose own words hold $name, ${ or $( : Claude Code cannot check
# a variable before it runs, so the command can wait on a prompt. "A git command" = git in command position (line
# start, after ; & | ( ` { or do/then/else/rtk/nice -n N), up to the next ; & | or newline: `W=/x; ls $W; git -C /x log`
# passes. Single-quoted text, comments and here-documents with a quoted delimiter (<<'EOF') are literal, so a commit
# message 'costs $5' or a python here-doc passes. The refusal shows the command with the paths written out when the
# variables were set to plain paths in the same command. The logic is in git-guard.mjs, next to this file; needs node.
exec node "$(dirname "$0")/git-guard.mjs" var
