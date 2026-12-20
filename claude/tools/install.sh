#!/bin/bash
# tools/install.sh [home|work] [--config home|generic] [--force] [--no-dev-skills] [skill ...]
# Copies this repo's skills/<name> to ~/.claude/skills/<name> (only names this repo has; synced/, .trash/ and
# anyone else's skills are left alone). Naming skills installs only those. When an installed copy differs from
# the repo it prints the difference and stops before copying anything, unless --force, so a hand edit is not lost.
# Each copy gets a .installed-sum (checksum of the files as installed); a later run whose installed copy still
# matches it was not edited, so a repo update overwrites silently. No .installed-sum (installed by an older
# install.sh) counts as possibly edited, once.
# With home or work it also copies profiles/<that>.yml to ~/.claude/priorities.yml, only if that file is missing.
# With --config home|generic it copies templates/coordinator.<that>.md to ~/.claude/coordinator.md (the coordinator
# skill's per-machine config), only if that file is missing; it never overwrites one. An existing one gets each ## heading
# new in the template appended (tools/coordinator-config.mjs; its lines are left as they are) and the run names them.
# The dev skills (build-loop, review-loop and their shared _loop folder) come with two agents, agents/*.md, copied to
# ~/.claude/agents/ under the same hand-edit rule (checksums in agents/.roundhouse-installed). --no-dev-skills leaves the
# dev skills and the agents out. _loop/.installed-from records this checkout's path, so the skills find tools/loop-ledger.mjs;
# stories/.installed-from does the same for the stories skill and tools/stories.mjs.
set -euo pipefail

REPO="$(cd "$(dirname "$0")/.." && pwd)"
# Claude Code's config dir: $CLAUDE_CONFIG_DIR when set (a second profile on the same Mac), else ~/.claude.
CDIR="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
DEST="${CLAUDE_SKILLS_DIR:-$CDIR/skills}"
PROFILE_DEST="${CLAUDE_PRIORITIES:-$CDIR/priorities.yml}"
CONFIG_DEST="${CLAUDE_COORDINATOR_CONFIG:-$CDIR/coordinator.md}"
AGENTS_DEST="${CLAUDE_AGENTS_DIR:-$CDIR/agents}"
DEV_SKILLS="build-loop review-loop rework-change prove _loop"
is_dev() { case " $DEV_SKILLS " in *" $1 "*) return 0 ;; esac; return 1; }
profile="" config="" force=0 nodev=0 names=()
while [ $# -gt 0 ]; do
  case "$1" in
    home|work) profile="$1" ;;
    --config) config="${2:-}"; shift ;;
    --config=*) config="${1#--config=}" ;;
    --force) force=1 ;;
    --no-dev-skills) nodev=1 ;;
    -h|--help) sed -n '2,16p' "$0"; exit 0 ;;
    -*) echo "unknown flag $1" >&2; exit 2 ;;
    *) names+=("$1") ;;
  esac
  shift
done
if [ -n "$config" ] && [ ! -f "$REPO/templates/coordinator.$config.md" ]; then
  echo "--config takes home or generic (no templates/coordinator.$config.md)" >&2; exit 2
fi
if [ ${#names[@]} -eq 0 ]; then
  for d in "$REPO"/skills/*/; do
    n="$(basename "$d")"
    if [ "$nodev" -eq 1 ] && is_dev "$n"; then continue; fi
    names+=("$n")
  done
fi
for n in "${names[@]}"; do
  if [ "$nodev" -eq 1 ] && is_dev "$n"; then echo "$n is a dev skill and --no-dev-skills leaves those out" >&2; exit 2; fi
  case "$n" in
    _*) [ -d "$REPO/skills/$n" ] || { echo "no support folder $n in $REPO/skills" >&2; exit 2; } ;;
    *) [ -f "$REPO/skills/$n/SKILL.md" ] || { echo "no skill named $n in $REPO/skills" >&2; exit 2; } ;;
  esac
done
# a dev skill needs the shared _loop folder and the agents
want_agents=0
for n in "${names[@]}"; do if is_dev "$n" && [ "$n" != _loop ]; then want_agents=1; fi; done
if [ "$want_agents" -eq 1 ] && [ -d "$REPO/skills/_loop" ]; then
  case " ${names[*]} " in *" _loop "*) ;; *) names+=("_loop") ;; esac
fi

SUMFILE=.installed-sum
FROMFILE=.installed-from
# checksum of a skill directory's files (names + contents), not counting the checksum and source files
dirsum() {
  (cd "$1" && find . -type f ! -name "$SUMFILE" ! -name "$FROMFILE" | LC_ALL=C sort | while IFS= read -r f; do shasum -a 256 "$f"; done | shasum -a 256 | cut -d' ' -f1)
}
same() { diff -rq -x "$SUMFILE" -x "$FROMFILE" "$1" "$2" >/dev/null 2>&1; }
AGENTSUMS="$AGENTS_DEST/.roundhouse-installed"
filesum() { shasum -a 256 "$1" | cut -d' ' -f1; }
recorded() { [ -f "$AGENTSUMS" ] && awk -v f="$1" '$1 == f { print $2 }' "$AGENTSUMS" | tail -1; }

# 1. refuse to overwrite a hand edit
differs=0
for n in "${names[@]}"; do
  if [ -d "$DEST/$n" ] && ! same "$REPO/skills/$n" "$DEST/$n"; then
    # untouched since our last copy (checksum matches): the repo moved ahead, not a hand edit
    if [ "$force" -eq 0 ] && ! { [ -f "$DEST/$n/$SUMFILE" ] && [ "$(cat "$DEST/$n/$SUMFILE")" = "$(dirsum "$DEST/$n")" ]; }; then
      echo "== $DEST/$n differs from the repo (- installed, + repo):"
      diff -ru "$DEST/$n" "$REPO/skills/$n" || true
      differs=1
    fi
  fi
done
if [ "$want_agents" -eq 1 ]; then
  for a in "$REPO"/agents/*.md; do
    [ -f "$a" ] || continue
    f="$(basename "$a")"; d="$AGENTS_DEST/$f"
    if [ -f "$d" ] && ! cmp -s "$a" "$d" && [ "$force" -eq 0 ] && [ "$(recorded "$f")" != "$(filesum "$d")" ]; then
      echo "== $d differs from the repo (- installed, + repo):"
      diff -u "$d" "$a" || true
      differs=1
    fi
  done
fi
if [ "$differs" -eq 1 ]; then
  echo "Stopped: nothing copied. Bring the change into the repo, or run again with --force to overwrite." >&2
  exit 1
fi

# 2. copy
mkdir -p "$DEST"
for n in "${names[@]}"; do
  if [ -d "$DEST/$n" ] && same "$REPO/skills/$n" "$DEST/$n"; then
    [ -f "$DEST/$n/$SUMFILE" ] || dirsum "$DEST/$n" > "$DEST/$n/$SUMFILE"
    echo "unchanged: $n"
  else
    state=$([ -d "$DEST/$n" ] && echo "updated" || echo "installed")
    rm -rf "$DEST/$n.installing"
    cp -R "$REPO/skills/$n" "$DEST/$n.installing"
    dirsum "$DEST/$n.installing" > "$DEST/$n.installing/$SUMFILE"
    rm -rf "$DEST/$n"
    mv "$DEST/$n.installing" "$DEST/$n"
    echo "$state: $n -> $DEST/$n"
  fi
done

# 2b. where these skills came from (the dev skills find tools/loop-ledger.mjs through it, the stories skill tools/stories.mjs)
for n in _loop stories; do
  if [ -d "$DEST/$n" ] && [ -d "$REPO/skills/$n" ]; then (cd "$REPO/.." && pwd) > "$DEST/$n/$FROMFILE"; fi
done

# 2c. the dev skills' agents
if [ "$want_agents" -eq 1 ]; then
  mkdir -p "$AGENTS_DEST"
  for a in "$REPO"/agents/*.md; do
    [ -f "$a" ] || continue
    f="$(basename "$a")"; d="$AGENTS_DEST/$f"
    if [ -f "$d" ] && cmp -s "$a" "$d"; then echo "unchanged: agent $f"; else
      state=$([ -f "$d" ] && echo "updated" || echo "installed")
      cp "$a" "$d.installing" && mv "$d.installing" "$d"
      echo "$state: agent $f -> $d"
    fi
    { [ -f "$AGENTSUMS" ] && awk -v f="$f" '$1 != f' "$AGENTSUMS"; echo "$f $(filesum "$d")"; } > "$AGENTSUMS.new"
    mv "$AGENTSUMS.new" "$AGENTSUMS"
  done
fi

# 3. the machine's priorities profile, only when missing
if [ -n "$profile" ]; then
  if [ -f "$PROFILE_DEST" ]; then
    echo "kept: $PROFILE_DEST (already there; edit it by hand)"
  else
    cp "$REPO/profiles/$profile.yml" "$PROFILE_DEST"
    echo "installed: profiles/$profile.yml -> $PROFILE_DEST"
  fi
fi

# 4. the coordinator's per-machine config, only when missing (never overwritten)
if [ -n "$config" ]; then
  if [ -e "$CONFIG_DEST" ]; then
    # never overwritten; a ## heading new in the template is appended (story #360) and named
    added=""
    if [ -f "$REPO/tools/coordinator-config.mjs" ] && command -v node >/dev/null 2>&1; then
      added="$(node "$REPO/tools/coordinator-config.mjs" --merge "$REPO/templates/coordinator.$config.md" "$CONFIG_DEST")" ||
        { echo "could not add the template's new headings to $CONFIG_DEST (it is unchanged)" >&2; added=""; }
    fi
    if [ -n "$added" ]; then echo "$added"; else echo "kept: $CONFIG_DEST (already there; edit it by hand)"; fi
  else
    mkdir -p "$(dirname "$CONFIG_DEST")"
    cp "$REPO/templates/coordinator.$config.md" "$CONFIG_DEST"
    echo "installed: templates/coordinator.$config.md -> $CONFIG_DEST"
  fi
fi
